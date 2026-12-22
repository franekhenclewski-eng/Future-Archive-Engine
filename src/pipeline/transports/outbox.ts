/**
 * `outbox`: staging for a transport that FAE cannot call itself: an agent session's own tools hand the files to the
 * person in the Claude app (docs/production/SCENARIO_H.md).
 *
 *  claude-file      output/<id>/outbox/v<NNNN>-claude-file-<6 hex>/: the preview, the poster, the film and the package's
 *                   manifest.json. The agent sends each with its session file tool (SendUserFile) and records the tool's
 *                   result with `fae catalogue receipt`. The size limit of a file card is not known (measured in
 *                   scenario H), so nothing is refused here: a film the card refuses is recorded `failed` with the limit,
 *                   and the film is never split.
 *  claude-artifact  output/<id>/outbox/v<NNNN>-claude-artifact-<6 hex>/: the preview and the poster, each at most 32 MiB
 *                   (publish_files), with a small index.html that labels the preview as a preview. Never the film.
 *                   NOT TESTED (candidate).
 *
 * The outbox must be inside the repository working directory (an agent's file tools send files from there), so it is
 * refused when FAE_OUTPUT_DIR points outside it. Files are hard links of the package's where the filesystem allows,
 * otherwise copies verified by SHA-256. The staging directory is new for every delivery and never rewritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { storedPath, versionFileNames, versionTag } from '../catalogue.js';
import { packageFiles } from '../deliver.js';
import { fileSha256, tempTag } from '../production.js';
import type { DeliveryTransport, Refusal, StagedFile, TransportTarget } from './types.js';

/** publish_files takes at most 32 MiB a file. */
export const CLAUDE_ARTIFACT_MAX_BYTES = 32 * 1024 * 1024;

export const OUTBOX_TARGETS: readonly TransportTarget[] = ['claude-file', 'claude-artifact'];

/** link errors after which a file is copied instead (another device; a filesystem without hard links; too many links) */
const LINK_FALLBACK = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK']);

const realDir = (dir: string) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** Whether `dir` is `root` or inside it (real paths: a symbolic link does not take a directory outside). */
export function insideDir(dir: string, root: string): boolean {
  const rel = path.relative(realDir(root), realDir(dir));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Put a package file into the outbox: a hard link, else a copy verified by SHA-256. Returns whether it is a link. */
function stageFile(src: string, dst: string, sha256: string): boolean {
  try {
    fs.linkSync(src, dst);
    return true;
  } catch (e) {
    if (!LINK_FALLBACK.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  if (fileSha256(dst) !== sha256) throw new Error(`the copy of ${path.basename(src)} in the outbox differs from the package's`);
  return false;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The page claude-artifact publishes: the preview, labelled as a preview (never as the film), and the poster. */
function artifactPage(title: string, version: string, quality: string, preview: string | undefined, poster: string | undefined): string {
  const t = escapeHtml(`${title} — ${version} (${quality}) — PREVIEW`);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${t}</title></head>`,
    '<body style="margin:0;background:#111;color:#eee;font-family:sans-serif;text-align:center">',
    `<h1 style="font-size:1rem;font-weight:normal">${t}</h1>`,
    '<p style="font-size:.85rem">A preview at half the film’s size, for review. It is not the delivered film.</p>',
    preview ? `<video controls playsinline style="max-width:100%;max-height:80vh" src="${escapeHtml(preview)}"${poster ? ` poster="${escapeHtml(poster)}"` : ''}></video>` : '',
    !preview && poster ? `<img alt="poster" style="max-width:100%;max-height:80vh" src="${escapeHtml(poster)}">` : '',
    '</body>',
    '</html>',
    '',
  ]
    .filter((l) => l !== '')
    .join('\n');
}

export const outbox: DeliveryTransport = {
  id: 'outbox',
  where: 'agent-session',
  available(ctx, target) {
    if (!target) return { ok: false, reason: 'outbox needs a target: --target=claude-file (the session file tool) or --target=claude-artifact (publish_files, the preview only)' };
    if (!OUTBOX_TARGETS.includes(target)) return { ok: false, reason: `unknown outbox target ${JSON.stringify(target)} (${OUTBOX_TARGETS.join(', ')})` };
    if (!insideDir(ctx.outputDir, ctx.workDir))
      return {
        ok: false,
        reason:
          'the output directory (FAE_OUTPUT_DIR) is outside the repository working directory: an agent session sends files from the working directory only. Set FAE_OUTPUT_DIR inside it (output/_scratch/<name>)',
      };
    return { ok: true };
  },
  maxFileBytes: (target) => (target === 'claude-artifact' ? CLAUDE_ARTIFACT_MAX_BYTES : 'unknown'),
  async stage(version, pkgDir, opts) {
    const target = opts.target;
    if (!target || !OUTBOX_TARGETS.includes(target)) throw new Error(`outbox needs a target (${OUTBOX_TARGETS.join(', ')})`);
    const pkg = packageFiles(pkgDir);
    const names = versionFileNames(version.project, version.version, version.quality);
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'manifest.json'), 'utf8')) as { title?: string; film?: { file?: string } | null };
    const film = manifest.film?.file ?? names.film;
    // what each target hands on, in the order the person should open them
    const wanted = target === 'claude-file' ? [names.preview, names.poster, film, 'manifest.json'] : [names.preview, names.poster];
    const limit = outbox.maxFileBytes(target);
    const dir = path.join(outDir(version.project).outbox, `${versionTag(version.version)}-${target}-${opts.suffix}`);
    if (fs.existsSync(dir)) throw new Error(`${storedPath(dir)} exists already: an outbox is never rewritten`);
    const tmp = `${dir}.tmp-${tempTag()}`;
    fs.mkdirSync(tmp, { recursive: true });
    const files: StagedFile[] = [];
    const refused: Refusal[] = [];
    try {
      for (const name of wanted) {
        const f = pkg.find((x) => x.name === name);
        if (!f) {
          refused.push({ name, bytes: 0, reason: 'not in the package (the version has no such file: see its `missing` list)' });
          continue;
        }
        if (typeof limit === 'number' && f.bytes > limit) {
          refused.push({ name, bytes: f.bytes, reason: `larger than the ${target} limit of ${limit} B (${(limit / 1024 / 1024).toFixed(0)} MiB)` });
          continue;
        }
        const linked = stageFile(f.file, path.join(tmp, name), f.sha256);
        files.push({ name, file: path.join(dir, name), sha256: f.sha256, bytes: f.bytes, linked });
      }
      if (target === 'claude-artifact' && files.length) {
        const has = (n: string) => files.some((f) => f.name === n);
        const page = artifactPage(
          manifest.title ?? version.title,
          versionTag(version.version),
          version.quality,
          has(names.preview) ? names.preview : undefined,
          has(names.poster) ? names.poster : undefined,
        );
        fs.writeFileSync(path.join(tmp, 'index.html'), page);
        files.push({ name: 'index.html', file: path.join(dir, 'index.html'), sha256: fileSha256(path.join(tmp, 'index.html')), bytes: Buffer.byteLength(page) });
      }
      if (!files.some((f) => f.name !== 'index.html' && f.name !== 'manifest.json'))
        throw new Error(`nothing to stage for ${target}: ${refused.map((r) => `${r.name}: ${r.reason}`).join('; ') || 'no file'}`);
      fs.renameSync(tmp, dir);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    const filmFile = files.find((f) => f.name === film);
    return {
      transport: 'outbox',
      target,
      dir,
      files,
      refused,
      location: {
        path: storedPath(dir),
        note:
          target === 'claude-file'
            ? 'staged for the agent session’s file tool (SendUserFile): the agent sends each file and records the tool’s result (fae catalogue receipt)'
            : 'staged for publish_files: the preview and the poster only, labelled as a preview (NOT TESTED)',
      },
      next:
        target === 'claude-file'
          ? [
              `the agent sends ${files.map((f) => f.name).join(', ')} with its session file tool, preview first`,
              `after each: fae catalogue receipt ${version.project} v${version.version} --delivery=<id> --sent-sha256=<the file's sha256> --evidence="<the tool's result>"`,
              filmFile ? `a size refusal of the film: --state=failed with the limit; the preview still goes, and the film is never split` : '',
              `the person opens each card and plays it: fae catalogue confirm ${version.project} v${version.version} --delivery=<id> --by=<who> --note="<duration, what the poster shows>"`,
            ].filter(Boolean)
          : [`publish_files with ${files.map((f) => f.name).join(', ')}; the page labels the preview as a preview (never the film)`],
    };
  },
};
