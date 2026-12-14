/**
 * Register the film the run made: its record in the run's history entry (file, sha256, size, duration) and, for a draft
 * or preview, the run's own copy (draft-history.ts), which the next run cannot overwrite.
 */
import path from 'node:path';
import { recordedPath } from '../../core/paths.js';
import { probe } from '../../lib/media/ffmpeg.js';
import { archiveDraft } from '../draft-history.js';
import { fileSha256, scriptHash, type HistoryEntry } from '../production.js';
import { needs, type RunContext } from '../run-context.js';

export async function registerStage(ctx: RunContext): Promise<NonNullable<HistoryEntry['output']>> {
  const { projectId, opts, runId, spec, dirs } = ctx;
  const finalFile = needs(ctx.finalFile, 'the film');
  const p = await probe(finalFile);
  const output: NonNullable<HistoryEntry['output']> = {
    file: recordedPath(finalFile),
    sha256: fileSha256(finalFile),
    bytes: Number(p.format.size),
    duration: Number(p.format.duration),
  };
  // drafts and previews keep their own copy (draft-history.ts): the next run overwrites final/ and qc/
  const archived = archiveDraft({
    projectId,
    quality: opts.quality,
    runId,
    sha256: output.sha256,
    scriptHash: scriptHash(spec),
    files: {
      'film.mp4': finalFile,
      'captions.srt': finalFile.replace(/\.mp4$/, '.srt'),
      'qc-report.json': path.join(dirs.qc, 'report.json'),
      'contact-sheet.jpg': path.join(dirs.qc, 'contact-sheet.jpg'),
    },
  });
  if (archived) output.archived = recordedPath(archived);
  return output;
}
