/**
 * The film: the shots cut together with the soundtrack, captions and graphics, encoded for review or delivery, then
 * validated (validateVideo, docs/production/adr/ADR-039-encode-validate-audio.md): a film that fails its validation is
 * encoded once more, and a second failure fails the run (a permanent error; the file is moved aside to
 * `<film>.invalid.mp4`, never left as the film). The run keeps the evidence (`evidence.video`), the validation
 * (`runs/<runId>/validation.json`) and the encoding record (`runs/<runId>/encoding.json`), and the context carries both
 * for the register stage to put into the run's output record.
 */
import fs from 'node:fs';
import path from 'node:path';
import { recordedPath } from '../../core/paths.js';
import { tempPath } from '../../core/atomic-write.js';
import { encoderInfo } from '../../lib/media/ffmpeg.js';
import { encodingRecord, type EncodingRecord } from '../../lib/media/encoding.js';
import { composeFilm, mixSource, type AudioSource, type FilmEncoding } from '../../engines/editing/index.js';
import { validateVideo, validationProblems, validationSummary, type VideoValidation } from '../../engines/qc/index.js';
import { PermanentError } from '../cache.js';
import { writeRunFile } from '../journal.js';
import type { HistoryEntry } from '../production.js';
import { needs, type RunContext } from '../run-context.js';
import { NO_AUDIO_REASON, silentRun } from './audio.js';

/** The composed film's encoding record and the summary of its validation (what HistoryEntry.output keeps of them). */
export interface ComposedFilm {
  encoding: EncodingRecord;
  validation: NonNullable<NonNullable<HistoryEntry['output']>['validation']>;
}

declare module '../run-context.js' {
  interface RunContext {
    /** set by the compose stage: the film's encoding record and validation summary (register records them) */
    composed?: ComposedFilm;
  }
}

/** output/<id>/final/<id>.mp4 for a final run, <id>.<quality>.mp4 otherwise. */
export function finalFileOf(ctx: Pick<RunContext, 'projectId' | 'opts' | 'dirs'>): string {
  const suffix = ctx.opts.quality === 'final' ? '' : `.${ctx.opts.quality}`;
  return path.join(ctx.dirs.final, `${ctx.projectId}${suffix}.mp4`);
}

/** The run's soundtrack: the mix the audio stage built, or none with `--audio none`. */
export function audioSourceOfRun(ctx: Pick<RunContext, 'opts' | 'sound' | 'entry'>): AudioSource {
  if (silentRun(ctx.opts)) return { kind: 'none', reason: ctx.entry.audio?.reason ?? NO_AUDIO_REASON };
  return mixSource(needs(ctx.sound, 'the soundtrack').mixFile);
}

/** Validate the composed film against its preset and the spec: every stream decoded, its SHA-256 computed. */
export function validateFilm(ctx: Pick<RunContext, 'spec' | 'timeline'>, file: string, encoding: Pick<FilmEncoding, 'video'>, audio: AudioSource): Promise<VideoValidation> {
  const { spec, timeline } = ctx;
  return validateVideo(
    file,
    {
      preset: encoding.video,
      width: spec.format.width,
      height: spec.format.height,
      fps: timeline.fps,
      duration: timeline.duration,
      durationRange: { min: spec.format.minDuration, max: spec.format.maxDuration },
      frames: timeline.totalFrames,
      audio: audio.kind === 'none' ? 'none' : 'mix',
      color: spec.delivery?.color,
    },
    { decode: 'strict', hash: true },
  );
}

/** What the register stage puts into HistoryEntry.output for the composed film (nothing before compose ran). */
export function composedOutput(ctx: Pick<RunContext, 'composed'>): Pick<NonNullable<HistoryEntry['output']>, 'encoding' | 'validation'> {
  return ctx.composed ? { encoding: ctx.composed.encoding, validation: ctx.composed.validation } : {};
}

/**
 * Copy `src` over `dst` through a temporary file and a rename, never into the old file: a hard link to the old `dst`
 * (a delivery package, a registered version) keeps its bytes.
 */
export function replaceFileWithCopy(src: string, dst: string): void {
  const tmp = tempPath(dst);
  try {
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * `<film>.invalid.mp4` (`.invalid` before any extension): where a film that failed its validation is kept. Never the
 * film's own path, whatever its suffix, because the stage removes it after a valid second encode.
 */
export function invalidFileOf(finalFile: string): string {
  const { dir, name, ext } = path.parse(finalFile);
  return path.join(dir, `${name}.invalid${ext}`);
}

/** Compose the film, validate it (one re-encode on failure) and put its captions beside it (<film>.srt). Returns the film. */
export async function composeStage(ctx: RunContext): Promise<string> {
  const { spec, timeline, opts, dirs, log, entry } = ctx;
  const finalFile = (ctx.finalFile ??= finalFileOf(ctx));
  const invalid = invalidFileOf(finalFile);
  const audio = audioSourceOfRun(ctx);
  const shotFiles = needs(ctx.shotFiles, 'the shot files');
  const subtitlesFile = needs(ctx.subs, 'the captions').assFile;
  const compose = () =>
    composeFilm({
      timeline,
      shotFiles,
      audio,
      subtitlesFile,
      outFile: finalFile,
      size: { width: spec.format.width, height: spec.format.height },
      encode: opts.quality === 'final' ? 'delivery' : 'review',
      color: spec.delivery?.color,
      log,
    });
  /** move the composed film aside: a film that failed its validation is never left as the film */
  const setAside = (): boolean => (fs.existsSync(finalFile) ? (fs.renameSync(finalFile, invalid), true) : false);
  let made = await compose();
  let validation = await validateFilm(ctx, finalFile, made.encoding, audio);
  if (!validation.ok) {
    log.warn('the composed film failed its validation — encoding it once more', { failed: validation.failed, problems: validationProblems(validation).slice(0, 1000) });
    // aside before the second encode, so a run stopped during it (killed, or the encode failing) leaves no failed film
    // as the film
    setAside();
    made = await compose();
    validation = await validateFilm(ctx, finalFile, made.encoding, audio);
    // the second encode is valid: the first one's file is of no further use
    if (validation.ok) fs.rmSync(invalid, { force: true });
  }
  const qShots = ctx.state.shots[opts.quality] ?? {};
  const encoding = encodingRecord(await encoderInfo(), {
    video: made.encoding.video,
    audio: made.encoding.audio,
    args: made.encoding.encoderArgs,
    color: spec.delivery?.color,
    metadataTags: false,
    intermediates: spec.shots.map((s) => qShots[s.id]?.frameSet?.encoder),
  });
  entry.evidence = { ...entry.evidence, video: { ok: validation.ok, at: validation.at } };
  ctx.composed = { encoding, validation: validationSummary(validation) };
  // the journal is evidence, not authority: a file it cannot take never fails (or re-encodes) a validated film
  for (const [name, value] of [
    ['validation.json', { ...validation, file: recordedPath(finalFile) }],
    ['encoding.json', encoding],
  ] as const)
    try {
      writeRunFile(ctx, name, value);
    } catch (e) {
      log.warn('could not write the run journal (it is evidence only; the record is kept on the run)', { file: name, error: (e as Error).message.slice(0, 300) });
    }
  if (!validation.ok) {
    const kept = setAside() ? `kept as ${path.basename(invalid)}` : 'no file was left';
    throw new PermanentError(`the composed film failed its validation twice (${kept}): ${validationProblems(validation)}`);
  }
  log.info('film validated', {
    preset: validation.preset,
    checks: validation.checks.filter((c) => c.status === 'pass').length,
    skipped: validation.checks.filter((c) => c.status === 'skipped').map((c) => c.id),
  });
  replaceFileWithCopy(path.join(dirs.edit, 'captions.srt'), finalFile.replace(/\.mp4$/, '.srt'));
  return finalFile;
}
