/**
 * The soundtrack (narration, ambience, effects, music; mixed and loudness-normalised) and the captions and graphics
 * laid over the film.
 *
 * `--audio none` (only when the operator asks for it, never chosen automatically) makes a film without a soundtrack:
 * no mix is built, the film has no narration and so no narration captions (overlays are still burned in), the run
 * records `audio: {present: false, reason}`, and QC finds every check of the sound not applicable and blocking, so such
 * a film is never ready for review (docs/production/adr/ADR-039-encode-validate-audio.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from '../../core/paths.js';
import { writeFileAtomic } from '../../core/atomic-write.js';
import { buildSoundtrack, type SoundtrackResult } from '../../engines/audio/index.js';
import { buildSubtitles } from '../../engines/editing/index.js';
import { PermanentError } from '../cache.js';
import { whyNoNarration } from '../production.js';
import { needs, type RunContext, type RunOptions } from '../run-context.js';

/** Why a film has no soundtrack: the operator asked for one without (the only way a film gets none). */
export const NO_AUDIO_REASON = 'requested with --audio none';

/** Refuse an audio option this pipeline does not know (mix and none are honoured). */
export function assertAudioOptionsAvailable(opts: Pick<RunOptions, 'audio'>): void {
  const a: unknown = opts.audio;
  if (a !== undefined && a !== 'mix' && a !== 'none') throw new PermanentError(`--audio takes mix or none, not "${String(a)}"`);
}

/** Is this run making a film without a soundtrack (`--audio none`)? */
export const silentRun = (opts: Pick<RunOptions, 'audio'>): boolean => opts.audio === 'none';

/** Build the soundtrack from the spec (with the run's narration override applied); none with `--audio none`. */
export async function audioStage(ctx: RunContext): Promise<SoundtrackResult | undefined> {
  assertAudioOptionsAvailable(ctx.opts);
  const { timeline, dirs, projectId, log, entry } = ctx;
  if (silentRun(ctx.opts)) {
    ctx.sound = undefined;
    entry.audio = { present: false, reason: NO_AUDIO_REASON };
    // the cue sheet QC and the delivery read: empty, so no sound of an earlier run is reported for this film
    fs.mkdirSync(dirs.audio, { recursive: true });
    writeFileAtomic(path.join(dirs.audio, 'cues.json'), JSON.stringify({ duration: timeline.duration, lines: [], cues: [] }, null, 2));
    log.warn('no soundtrack (--audio none): the film is silent, has no narration captions and can never be approved');
    return undefined;
  }
  const sound = await buildSoundtrack(needs(ctx.audioSpec, 'the audio spec'), timeline, { dir: dirs.audio, projectDir: projectDir(projectId), log: log.child('audio') });
  ctx.sound = sound;
  return sound;
}

/** Record which narration the film has, and say so when it is not production audio. */
export function noteNarration(ctx: RunContext): void {
  const decision = needs(ctx.decision, 'the run decision');
  const { entry, log } = ctx;
  if (silentRun(ctx.opts)) {
    entry.narration = { provider: 'none', override: decision.override, tiers: [], production: false };
    log.warn('the film has no narration (--audio none) — it is blocked from production readiness');
    return;
  }
  const sound = needs(ctx.sound, 'the soundtrack');
  entry.narration = { provider: decision.provider, override: decision.override, tiers: sound.voiceTiers, production: sound.narrationIsProduction };
  // a spec with no narration line makes no voice: not a scratch one, none (QC's narration check blocks the film)
  const none = whyNoNarration(entry.narration);
  if (none) log.warn(`the film has no narration: ${none} — it is blocked from production readiness`);
  else if (!sound.narrationIsProduction)
    log.warn('narration is NOT production audio (scratch/placeholder voice) — the film will be blocked from production readiness', {
      tiers: sound.voiceTiers,
      providers: [...new Set(sound.lines.map((l) => l.provider))],
    });
  else log.info('narration voice', { tiers: sound.voiceTiers, providers: [...new Set(sound.lines.map((l) => l.provider))] });
}

/**
 * Captions and graphics: output/<id>/edit/film.ass, captions.srt and the layout of every box (QC reads it). A film
 * without a soundtrack has no narration captions; its graphics are burned in as ever.
 */
export async function captionsStage(ctx: RunContext): Promise<{ assFile: string; boxes: ReturnType<typeof buildSubtitles>['boxes'] }> {
  const { spec, timeline, dirs } = ctx;
  const lines = silentRun(ctx.opts) ? [] : needs(ctx.sound, 'the soundtrack').lines;
  fs.mkdirSync(dirs.edit, { recursive: true });
  const b = buildSubtitles(spec, timeline, lines);
  const assFile = path.join(dirs.edit, 'film.ass');
  fs.writeFileSync(assFile, b.ass);
  fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), b.srt);
  fs.writeFileSync(path.join(dirs.edit, 'layout.json'), JSON.stringify(b.boxes, null, 2));
  const subs = { assFile, boxes: b.boxes };
  ctx.subs = subs;
  return subs;
}
