/**
 * Final composition with FFmpeg:
 *   shot intermediates → cuts (concat) / transitions (xfade over tail handles)
 *   → burned-in captions & archive graphics (libass, bundled fonts)
 *   → soundtrack mux → H.264 High / AAC-LC MP4, 1080x1920, 30 fps, faststart.
 *
 * The graph is generated from the timeline, so the film length always equals
 * the sum of shot durations (see src/core/timeline.ts).
 *
 * The soundtrack is an AudioSource: the mix (the default, and every film made before it), or none, only when the
 * operator asked for a film without sound (`--audio none`): then no audio input, map, filter or encoder is given and
 * the film is encoded with `-an` (docs/production/adr/ADR-039-encode-validate-audio.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Timeline } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { paths } from '../../core/paths.js';
import { ffmpeg } from '../../lib/media/ffmpeg.js';
import { ENCODE_PRESETS, deliveryColorFilter, filmPresetId, type DeliveryColor } from '../../lib/media/encoding.js';

/** The soundtrack of a film: the mixed soundtrack (48 kHz stereo WAV), or none, with the reason the operator gave. */
export type AudioSource = { kind: 'mix'; file: string; sampleRate: 48000; channels: 2 } | { kind: 'none'; reason: string };

/** The mix in `file` (what the audio engine writes: 48 kHz, stereo). */
export const mixSource = (file: string): AudioSource => ({ kind: 'mix', file, sampleRate: 48000, channels: 2 });

/** The comment tag of every film. */
export const FILM_COMMENT = 'comment=Produced with Future Archive Engine';

const XFADE: Record<string, string> = { dissolve: 'fade', 'dip-to-black': 'fadeblack', 'dip-to-white': 'fadewhite' };

/** Build the -filter_complex video chain. Exported for unit tests. */
export function buildVideoGraph(timeline: Timeline, size: { width: number; height: number }, subtitlesFile?: string, color: DeliveryColor = 'legacy'): { graph: string; out: string } {
  const fps = timeline.fps;
  const parts: string[] = [];
  timeline.shots.forEach((_s, i) => {
    parts.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${fps},scale=${size.width}:${size.height}:flags=lanczos,setsar=1,format=yuv420p,settb=1/${fps}[v${i}]`);
  });
  let cur = 'v0';
  let length = timeline.shots[0].duration;
  for (let i = 1; i < timeline.shots.length; i++) {
    const prev = timeline.shots[i - 1];
    const t = prev.transitionOut;
    const next = `x${i}`;
    if (t.type === 'cut' || prev.handle === 0) {
      parts.push(`[${cur}]trim=duration=${length.toFixed(6)},setpts=PTS-STARTPTS[t${i}]`);
      // concat resets the timebase to 1/1000000; xfade needs both inputs on the same timebase
      parts.push(`[t${i}][v${i}]concat=n=2:v=1:a=0,settb=1/${fps}[${next}]`);
    } else {
      parts.push(`[${cur}][v${i}]xfade=transition=${XFADE[t.type]}:duration=${prev.handle.toFixed(6)}:offset=${length.toFixed(6)}[${next}]`);
    }
    cur = next;
    length += timeline.shots[i].duration;
  }
  let tail = `[${cur}]trim=duration=${timeline.duration.toFixed(6)},setpts=PTS-STARTPTS`;
  if (subtitlesFile) {
    const esc = (p: string) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    tail += `,subtitles=filename='${esc(subtitlesFile)}':fontsdir='${esc(paths.fonts)}'`;
  }
  // the delivery matrix (legacy adds nothing: the graph of every earlier film is unchanged)
  const conv = deliveryColorFilter(color);
  if (conv) tail += `,${conv}`;
  tail += `,format=yuv420p[vout]`;
  parts.push(tail);
  return { graph: parts.join(';\n'), out: 'vout' };
}

export interface ComposeOptions {
  timeline: Timeline;
  shotFiles: string[];
  /** the soundtrack: the mix, or none (`--audio none`) */
  audio?: AudioSource;
  /** the mix as a file: the same as `audio: mixSource(file)` (the form every caller used before AudioSource) */
  audioFile?: string;
  subtitlesFile?: string;
  outFile: string;
  size: { width: number; height: number };
  /** delivery (final quality, default) or review (drafts and previews: fast preset, see REVIEW_VIDEO_ARGS) */
  encode?: 'delivery' | 'review';
  /** delivery colour pipeline (encoding.ts DELIVERY_COLORS); legacy when absent */
  color?: DeliveryColor;
  log: Logger;
}

/** The soundtrack the options give: `audio`, or the mix of `audioFile`; exactly one of the two. */
export function audioSourceOf(o: Pick<ComposeOptions, 'audio' | 'audioFile'>): AudioSource {
  if (o.audio && o.audioFile !== undefined) throw new Error('composeFilm: give audio or audioFile, not both');
  if (o.audio) return o.audio;
  if (o.audioFile !== undefined) return mixSource(o.audioFile);
  throw new Error('composeFilm: no soundtrack given (audio: { kind: "none", reason } makes a film without one)');
}

/** What composeFilm encodes with: the presets, and the encoder arguments (no input, graph or output file in them). */
export interface FilmEncoding {
  video: 'delivery-h264@1.0.0' | 'review-h264@1.0.0';
  audio: 'audio-aac@1.0.0' | null;
  encoderArgs: string[];
}

/**
 * The ffmpeg arguments of a composition (after `-hide_banner -nostdin -y`), and its encoding. Pure: a film with the mix
 * gets exactly the arguments every earlier film got; a film without audio gets no audio input, map, filter or encoder
 * and `-an` in their place.
 */
export function composeArgs(o: Pick<ComposeOptions, 'timeline' | 'shotFiles' | 'encode'> & { audio: AudioSource; graphFile: string; graphOut: string; partialFile: string }): {
  args: string[];
  encoding: FilmEncoding;
} {
  const { timeline, shotFiles, audio } = o;
  const video = filmPresetId(o.encode === 'review' ? 'review' : 'delivery');
  const mix = audio.kind === 'mix';
  const encoderArgs = [
    ...(mix ? ['-af', `atrim=0:${timeline.duration.toFixed(6)},asetpts=PTS-STARTPTS`] : []),
    ...ENCODE_PRESETS[video].args,
    '-r',
    String(timeline.fps),
    ...(mix ? ENCODE_PRESETS['audio-aac@1.0.0'].args : ['-an']),
    '-t',
    timeline.duration.toFixed(6),
    '-metadata',
    FILM_COMMENT,
  ];
  const args = [
    ...shotFiles.flatMap((f) => ['-i', f]),
    ...(mix ? ['-i', audio.file] : []),
    '-filter_complex_script',
    o.graphFile,
    '-map',
    `[${o.graphOut}]`,
    ...(mix ? ['-map', `${shotFiles.length}:a`] : []),
    ...encoderArgs,
    o.partialFile,
  ];
  return { args, encoding: { video, audio: mix ? 'audio-aac@1.0.0' : null, encoderArgs } };
}

export async function composeFilm(opts: ComposeOptions): Promise<{ file: string; seconds: number; ffmpegLog: string; encoding: FilmEncoding }> {
  const { timeline, shotFiles, outFile, log } = opts;
  const audio = audioSourceOf(opts);
  if (shotFiles.length !== timeline.shots.length) throw new Error('shot file count does not match timeline');
  for (const f of [...shotFiles, ...(audio.kind === 'mix' ? [audio.file] : [])]) if (!fs.existsSync(f)) throw new Error(`missing input ${f}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const { graph, out } = buildVideoGraph(timeline, opts.size, opts.subtitlesFile, opts.color);
  const graphFile = outFile.replace(/\.mp4$/, '.filtergraph.txt');
  fs.writeFileSync(graphFile, graph);
  const t0 = Date.now();
  const tmp = outFile.replace(/\.mp4$/, '.partial.mp4');
  const { args, encoding } = composeArgs({ timeline, shotFiles, encode: opts.encode, audio, graphFile, graphOut: out, partialFile: tmp });
  const r = await ffmpeg(args);
  fs.renameSync(tmp, outFile);
  const seconds = (Date.now() - t0) / 1000;
  log.info('film composed', { file: outFile, seconds, ...(audio.kind === 'none' ? { audio: `none (${audio.reason})` } : {}) });
  return { file: outFile, seconds, ffmpegLog: r.stderr, encoding };
}
