/**
 * The film: the shots cut together with the soundtrack, captions and graphics, encoded for review or delivery, then
 * validated (validateVideo, docs/production/adr/ADR-039-encode-validate-audio.md): a film that fails its validation is
 * encoded once more, and a second failure fails the run (a permanent error; the file is moved aside to
 * `<film>.invalid.mp4`, never left as the film). The run keeps the evidence (`evidence.video`), the validation
 * (`runs/<runId>/validation.json`) and the encoding record (`runs/<runId>/encoding.json`), and the context carries both
 * for the register stage to put into the run's output record, with the validated film's SHA-256.
 *
 * Two opt-ins of the spec (docs/production/adr/ADR-042-quality-downgrades-metadata.md): `delivery.metadata`
 * (`fae-tags@1.0.0`) embeds the run's `fae_*` tags in the film, and its validation expects them; `delivery.outputs`
 * with `master-prores@1.0.0` makes an editing master beside the film (`<film>.master.mov`) as a second output of the
 * same encode, validated against its preset (`runs/<runId>/master.json`). A master that cannot be made or fails its
 * validation is never left as one: the film is made without it and the run records the `master-skipped` downgrade.
 */
import fs from 'node:fs';
import path from 'node:path';
import { recordedPath } from '../../core/paths.js';
import { tempPath } from '../../core/atomic-write.js';
import { encoderInfo } from '../../lib/media/ffmpeg.js';
import { encodingRecord, type EncodingRecord } from '../../lib/media/encoding.js';
import { loadRenderConfig } from '../../core/config.js';
import { composeFilm, mixSource, type AudioSource, type FilmEncoding } from '../../engines/editing/index.js';
import { validateVideo, validationProblems, validationSummary, type VideoValidation } from '../../engines/qc/index.js';
import { PermanentError } from '../cache.js';
import { writeRunFile } from '../journal.js';
import { metadataTags, noteDowngrades, resolveRenderConfig } from '../render-config.js';
import type { HistoryEntry } from '../production.js';
import { needs, type RunContext } from '../run-context.js';
import { NO_AUDIO_REASON, silentRun } from './audio.js';

/** The composed film's encoding record and the summary of its validation (what HistoryEntry.output keeps of them). */
export interface ComposedFilm {
  encoding: EncodingRecord;
  validation: NonNullable<NonNullable<HistoryEntry['output']>['validation']>;
  /** the SHA-256 of the film as it was validated (the register stage registers only that film) */
  sha256: string;
  /** the `fae_*` tags embedded in the film (spec delivery.metadata), as its validation found them */
  tags?: Record<string, string>;
  /** the editing master made beside the film (spec delivery.outputs master-prores@1.0.0), validated */
  master?: { file: string; preset: 'master-prores@1.0.0'; sha256: string; bytes: number; validation: NonNullable<NonNullable<HistoryEntry['output']>['validation']> };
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

/** `<film>.master.mov` beside the film: where the editing master is made (spec delivery.outputs master-prores@1.0.0). */
export function masterFileOf(finalFile: string): string {
  const { dir, name } = path.parse(finalFile);
  return path.join(dir, `${name}.master.mov`);
}

/**
 * Validate the composed film (or its master: `preset`) against its preset and the spec: every stream decoded, its
 * SHA-256 computed, and the tags it was given (`encoding.tags`) expected.
 */
export function validateFilm(
  ctx: Pick<RunContext, 'spec' | 'timeline'>,
  file: string,
  encoding: Pick<FilmEncoding, 'video' | 'tags'> & { preset?: 'master-prores@1.0.0' },
  audio: AudioSource,
): Promise<VideoValidation> {
  const { spec, timeline } = ctx;
  return validateVideo(
    file,
    {
      preset: encoding.preset ?? encoding.video,
      width: spec.format.width,
      height: spec.format.height,
      fps: timeline.fps,
      duration: timeline.duration,
      durationRange: { min: spec.format.minDuration, max: spec.format.maxDuration },
      frames: timeline.totalFrames,
      audio: audio.kind === 'none' ? 'none' : 'mix',
      color: spec.delivery?.color,
      ...(!encoding.preset && encoding.tags && Object.keys(encoding.tags).length ? { tags: encoding.tags } : {}),
    },
    { decode: 'strict', hash: true },
  );
}

/**
 * The `fae_*` tags of the run's film when the spec opts in (delivery.metadata fae-tags@1.0.0), else undefined. The
 * render configuration is the run's (resolved when it started), or resolved here for a stage run on its own.
 */
export function filmTagsOfRun(ctx: RunContext): Record<string, string> | undefined {
  if (ctx.spec.delivery?.metadata !== 'fae-tags@1.0.0') return undefined;
  const config = ctx.renderConfig ?? resolveRenderConfig(ctx.spec, ctx.opts, { render: loadRenderConfig() });
  return metadataTags({
    projectId: ctx.projectId,
    runId: ctx.runId,
    config,
    specHash: ctx.entry.specHash ?? 'unknown',
    engine: ctx.entry.engine,
    downgrades: ctx.renderConfig ? noteDowngrades(ctx) : (ctx.entry.downgrades ?? []),
  });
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
  const masterFile = masterFileOf(finalFile);
  const wantsMaster = (spec.delivery?.outputs ?? []).includes('master-prores@1.0.0');
  // a master of an earlier run is never taken for this run's
  fs.rmSync(masterFile, { force: true });
  ctx.masterSkipped = undefined;
  const skipMaster = (why: string) => {
    ctx.masterSkipped = why;
    fs.rmSync(masterFile, { force: true });
    log.warn('the editing master was not made (recorded as a downgrade)', { reason: why.slice(0, 500) });
  };
  const compose = async () => {
    // the tags name the downgrades known before the encode (a master skipped after it is in the record only)
    const tagged = () => {
      const metadata = filmTagsOfRun(ctx);
      return metadata ? { metadata } : {};
    };
    const base = {
      timeline,
      shotFiles,
      audio,
      subtitlesFile,
      outFile: finalFile,
      size: { width: spec.format.width, height: spec.format.height },
      encode: opts.quality === 'final' ? ('delivery' as const) : ('review' as const),
      color: spec.delivery?.color,
      log,
    };
    if (!wantsMaster || ctx.masterSkipped !== undefined) return composeFilm({ ...base, ...tagged() });
    try {
      return await composeFilm({ ...base, ...tagged(), master: { file: masterFile } });
    } catch (e) {
      // the film is made without the master: the master is an extra output, never a reason to fail the film (its tags
      // now name the skipped master)
      skipMaster(`the encode with the master failed: ${(e as Error).message.slice(0, 300)}`);
      return composeFilm({ ...base, ...tagged() });
    }
  };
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
    metadataTags: !!made.encoding.tags,
    intermediates: spec.shots.map((s) => qShots[s.id]?.frameSet?.encoder),
  });
  entry.evidence = { ...entry.evidence, video: { ok: validation.ok, at: validation.at } };
  // the editing master, made by the same encode: validated against its own preset; one that fails is not kept
  let master: ComposedFilm['master'];
  if (validation.ok && made.master && made.encoding.master) {
    const mv = await validateFilm(ctx, made.master, { ...made.encoding, preset: made.encoding.master.preset }, audio);
    if (mv.ok)
      master = {
        file: made.master,
        preset: made.encoding.master.preset,
        sha256: mv.facts.sha256 ?? '',
        bytes: fs.statSync(made.master).size,
        validation: validationSummary(mv),
      };
    else skipMaster(`the master failed its validation: ${validationProblems(mv).slice(0, 300)}`);
  } else if (wantsMaster && ctx.masterSkipped === undefined && validation.ok) skipMaster('the encode made no master');
  ctx.composed = {
    encoding,
    validation: validationSummary(validation),
    sha256: validation.facts.sha256 ?? '',
    ...(made.encoding.tags ? { tags: { ...made.encoding.tags } } : {}),
    ...(master ? { master } : {}),
  };
  noteDowngrades(ctx);
  // the journal is evidence, not authority: a file it cannot take never fails (or re-encodes) a validated film
  for (const [name, value] of [
    ['validation.json', { ...validation, file: recordedPath(finalFile) }],
    ['encoding.json', encoding],
    ...(wantsMaster ? ([['master.json', master ? { ...master, file: recordedPath(master.file) } : { made: false, reason: ctx.masterSkipped ?? 'not made' }]] as const) : []),
  ] as const)
    try {
      writeRunFile(ctx, name, value);
    } catch (e) {
      log.warn('could not write the run journal (it is evidence only; the record is kept on the run)', { file: name, error: (e as Error).message.slice(0, 300) });
    }
  if (!validation.ok) {
    fs.rmSync(masterFile, { force: true });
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
