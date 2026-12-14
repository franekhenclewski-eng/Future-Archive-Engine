/**
 * The soundtrack (narration, ambience, effects, music; mixed and loudness-normalised) and the captions and graphics
 * laid over the film.
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from '../../core/paths.js';
import { buildSoundtrack, type SoundtrackResult } from '../../engines/audio/index.js';
import { buildSubtitles } from '../../engines/editing/index.js';
import { PermanentError } from '../cache.js';
import { needs, type RunContext, type RunOptions } from '../run-context.js';

/** Refuse audio options this pipeline cannot honour yet (a film without a soundtrack). */
export function assertAudioOptionsAvailable(opts: Pick<RunOptions, 'audio'>): void {
  if (opts.audio === 'none') throw new PermanentError('--audio none is not available yet');
}

/** Build the soundtrack from the spec (with the run's narration override applied). */
export async function audioStage(ctx: RunContext): Promise<SoundtrackResult> {
  assertAudioOptionsAvailable(ctx.opts);
  const { timeline, dirs, projectId, log } = ctx;
  const sound = await buildSoundtrack(needs(ctx.audioSpec, 'the audio spec'), timeline, { dir: dirs.audio, projectDir: projectDir(projectId), log: log.child('audio') });
  ctx.sound = sound;
  return sound;
}

/** Record which narration the film has, and say so when it is not production audio. */
export function noteNarration(ctx: RunContext): void {
  const decision = needs(ctx.decision, 'the run decision');
  const sound = needs(ctx.sound, 'the soundtrack');
  const { entry, log } = ctx;
  entry.narration = { provider: decision.provider, override: decision.override, tiers: sound.voiceTiers, production: sound.narrationIsProduction };
  if (!sound.narrationIsProduction)
    log.warn('narration is NOT production audio (scratch/placeholder voice) — the film will be blocked from production readiness', {
      tiers: sound.voiceTiers,
      providers: [...new Set(sound.lines.map((l) => l.provider))],
    });
  else log.info('narration voice', { tiers: sound.voiceTiers, providers: [...new Set(sound.lines.map((l) => l.provider))] });
}

/** Captions and graphics: output/<id>/edit/film.ass, captions.srt and the layout of every box (QC reads it). */
export async function captionsStage(ctx: RunContext): Promise<{ assFile: string; boxes: ReturnType<typeof buildSubtitles>['boxes'] }> {
  const { spec, timeline, dirs } = ctx;
  const sound = needs(ctx.sound, 'the soundtrack');
  fs.mkdirSync(dirs.edit, { recursive: true });
  const b = buildSubtitles(spec, timeline, sound.lines);
  const assFile = path.join(dirs.edit, 'film.ass');
  fs.writeFileSync(assFile, b.ass);
  fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), b.srt);
  fs.writeFileSync(path.join(dirs.edit, 'layout.json'), JSON.stringify(b.boxes, null, 2));
  const subs = { assFile, boxes: b.boxes };
  ctx.subs = subs;
  return subs;
}
