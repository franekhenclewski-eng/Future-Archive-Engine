/**
 * The files derived from a registered film (docs/production/adr/ADR-040-output-catalogue.md): the preview, half the
 * film's size (`preview-h264@1.0.0`), and the poster, one full-resolution PNG of a frame (`poster@1.0.0`). Each is
 * validated (validateVideo) as soon as it is made. One that cannot be made, or fails its validation, is removed and
 * reported (`ok: false` with the reason), never kept as if it were valid: the film's registration does not depend on it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeliveryColor } from '../core/delivery.js';
import { withoutLocalPaths } from '../core/paths.js';
import { ffmpeg } from '../lib/media/ffmpeg.js';
import { ENCODE_PRESETS, POSTER_DEFAULT_AT } from '../lib/media/encoding.js';
import { validateVideo, validationProblems, type VideoValidation } from '../engines/qc/index.js';

/** The film a derived file is made from and checked against (as its validation expects it). */
export interface FilmFacts {
  width: number;
  height: number;
  fps: number;
  /** seconds */
  duration: number;
  frames: number;
  /** the film's soundtrack: the mix, or none (`--audio none`) */
  audio: 'mix' | 'none';
  color?: DeliveryColor;
}

export interface DerivedFile {
  preset: 'preview-h264@1.0.0' | 'poster@1.0.0';
  file: string;
  /** made and valid; false: no file is left */
  ok: boolean;
  /** why it is not kept */
  reason?: string;
  /** its validation (absent when the encode itself failed) */
  validation?: VideoValidation;
}

/** A tool's message with the files named by their base names and every other local directory as records write it. */
function cleanMessage(text: string, files: string[]): string {
  let t = text;
  for (const f of files) for (const spelling of new Set([path.resolve(f), f])) t = t.split(spelling).join(path.basename(f));
  return withoutLocalPaths(t).replace(/\s+/g, ' ').trim().slice(0, 600);
}

/** Encode `out` with `args`, validate it, and keep it only when it is valid. */
async function derive(preset: DerivedFile['preset'], film: string, out: string, args: string[], validate: () => Promise<VideoValidation>): Promise<DerivedFile> {
  fs.rmSync(out, { force: true });
  try {
    await ffmpeg(args);
  } catch (e) {
    fs.rmSync(out, { force: true });
    return { preset, file: out, ok: false, reason: `the encode failed: ${cleanMessage((e as Error).message, [film, out])}` };
  }
  const validation = await validate();
  if (validation.ok) return { preset, file: out, ok: true, validation };
  fs.rmSync(out, { force: true });
  return { preset, file: out, ok: false, reason: `it failed its validation (${validation.failed.join(', ')}): ${cleanMessage(validationProblems(validation), [film, out])}`, validation };
}

/**
 * The preview of `film` in `out`: the preview preset's downscale, video and audio arguments (no audio stream for a film
 * without one), then validateVideo with every stream decoded and its SHA-256 computed. A film faster than High@3.1
 * holds at half size (above about 52 fps) fails the level check and leaves no preview.
 */
export function derivePreview(film: string, out: string, facts: FilmFacts): Promise<DerivedFile> {
  const p = ENCODE_PRESETS['preview-h264@1.0.0'];
  const audio = facts.audio === 'mix' ? ['-map', '0:a:0', ...(p.audioArgs ?? [])] : ['-an'];
  const args = ['-v', 'error', '-i', film, '-map', '0:v:0', ...audio, '-vf', p.filter ?? '', ...p.args, out];
  return derive('preview-h264@1.0.0', film, out, args, () =>
    validateVideo(
      out,
      { preset: 'preview-h264@1.0.0', width: facts.width, height: facts.height, fps: facts.fps, duration: facts.duration, frames: facts.frames, audio: facts.audio, color: facts.color },
      { decode: 'strict', hash: true },
    ),
  );
}

/** The time of the poster's frame: `at` seconds (default POSTER_DEFAULT_AT of the film), inside the film. */
export function posterTime(facts: Pick<FilmFacts, 'duration' | 'fps'>, at?: number): number {
  const last = Math.max(0, facts.duration - 1 / Math.max(1, facts.fps));
  const t = at ?? facts.duration * POSTER_DEFAULT_AT;
  return Math.min(Math.max(0, Number.isFinite(t) ? t : 0), last);
}

/** The poster of `film` in `out`: the frame at `at` seconds (posterTime) as the poster preset writes it, then validated. */
export function derivePoster(film: string, out: string, facts: FilmFacts, at?: number): Promise<DerivedFile> {
  const t = posterTime(facts, at);
  const args = ['-v', 'error', '-ss', t.toFixed(3), '-i', film, '-map', '0:v:0', ...ENCODE_PRESETS['poster@1.0.0'].args, out];
  return derive('poster@1.0.0', film, out, args, () => validateVideo(out, { preset: 'poster@1.0.0', width: facts.width, height: facts.height }, { decode: 'strict', hash: true }));
}
