/** The film: the shots cut together with the soundtrack, captions and graphics, encoded for review or delivery. */
import fs from 'node:fs';
import path from 'node:path';
import { composeFilm } from '../../engines/editing/index.js';
import { needs, type RunContext } from '../run-context.js';

/** output/<id>/final/<id>.mp4 for a final run, <id>.<quality>.mp4 otherwise. */
export function finalFileOf(ctx: Pick<RunContext, 'projectId' | 'opts' | 'dirs'>): string {
  const suffix = ctx.opts.quality === 'final' ? '' : `.${ctx.opts.quality}`;
  return path.join(ctx.dirs.final, `${ctx.projectId}${suffix}.mp4`);
}

/** Compose the film and put its captions beside it (<film>.srt). Returns the film. */
export async function composeStage(ctx: RunContext): Promise<string> {
  const { spec, timeline, opts, dirs, log } = ctx;
  const finalFile = (ctx.finalFile ??= finalFileOf(ctx));
  await composeFilm({
    timeline,
    shotFiles: needs(ctx.shotFiles, 'the shot files'),
    audioFile: needs(ctx.sound, 'the soundtrack').mixFile,
    subtitlesFile: needs(ctx.subs, 'the captions').assFile,
    outFile: finalFile,
    size: { width: spec.format.width, height: spec.format.height },
    encode: opts.quality === 'final' ? 'delivery' : 'review',
    color: spec.delivery?.color,
    log,
  });
  fs.copyFileSync(path.join(dirs.edit, 'captions.srt'), finalFile.replace(/\.mp4$/, '.srt'));
  return finalFile;
}
