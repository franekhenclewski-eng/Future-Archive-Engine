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
 *
 * Two opt-ins (docs/production/adr/ADR-042-quality-downgrades-metadata.md), both absent for every film made before
 * them, whose arguments are then exactly the ones they always were:
 *   - `metadata`: `fae_*` tags embedded in the film (`-movflags +faststart+use_metadata_tags`, one `-metadata` each);
 *   - `master`: an editing master (`master-prores@1.0.0`, ProRes 422 HQ in MOV) as a second output of the same
 *     encode: the composed picture is split after its last filter, so the film's encoder gets the very frames it gets
 *     without the master (the film's bytes are equal with and without it: tests/compose-master.test.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Timeline } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { paths } from '../../core/paths.js';
import { ffmpeg } from '../../lib/media/ffmpeg.js';
import { ENCODE_PRESETS, deliveryColorFilter, filmPresetId, type DeliveryColor } from '../../lib/media/encoding.js';

/** A key of the film's embedded metadata (`fae_` and lower-case letters, digits or `_`). */
export const FILM_TAG_KEY = /^fae_[a-z0-9_]+$/;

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
  /** `fae_*` tags embedded in the film (spec delivery.metadata); absent or empty: the comment alone, as ever */
  metadata?: Record<string, string>;
  /** the editing master (spec delivery.outputs master-prores@1.0.0), a second output of the same encode */
  master?: { file: string };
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
  /** the embedded `fae_*` tags (absent: none) */
  tags?: Record<string, string>;
  /** the editing master's preset and encoder arguments (absent: no master) */
  master?: { preset: 'master-prores@1.0.0'; encoderArgs: string[] };
}

/** The tags of a film in key order, each checked: a key FILM_TAG_KEY accepts, a value on one line. */
export function filmTags(tags: Record<string, string> | undefined): Array<[string, string]> {
  const out = Object.entries(tags ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [k, v] of out) {
    if (!FILM_TAG_KEY.test(k)) throw new Error(`film tag "${k}": a tag key is fae_ and lower-case letters, digits or _`);
    if (typeof v !== 'string' || /[\r\n\0]/.test(v)) throw new Error(`film tag ${k}: the value must be a string on one line`);
  }
  return out;
}

/** The graph output of the editing master when one is made (the film's output is then FILM_OUT). */
const FILM_OUT = 'vfilm';
const MASTER_OUT = 'vmaster';

/**
 * The ffmpeg arguments of a composition (after `-hide_banner -nostdin -y`), and its encoding. Pure: a film with the mix
 * gets exactly the arguments every earlier film got; a film without audio gets no audio input, map, filter or encoder
 * and `-an` in their place.
 */
export function composeArgs(
  o: Pick<ComposeOptions, 'timeline' | 'shotFiles' | 'encode' | 'metadata'> & {
    audio: AudioSource;
    graphFile: string;
    graphOut: string;
    partialFile: string;
    /** the master's partial file: the master is the second output (the graph must then end in FILM_OUT and MASTER_OUT) */
    masterPartialFile?: string;
  },
): {
  args: string[];
  encoding: FilmEncoding;
} {
  const { timeline, shotFiles, audio } = o;
  const video = filmPresetId(o.encode === 'review' ? 'review' : 'delivery');
  const mix = audio.kind === 'mix';
  const tags = filmTags(o.metadata);
  const atrim = mix ? ['-af', `atrim=0:${timeline.duration.toFixed(6)},asetpts=PTS-STARTPTS`] : [];
  const encoderArgs = [
    ...atrim,
    ...ENCODE_PRESETS[video].args,
    '-r',
    String(timeline.fps),
    ...(mix ? ENCODE_PRESETS['audio-aac@1.0.0'].args : ['-an']),
    '-t',
    timeline.duration.toFixed(6),
    '-metadata',
    FILM_COMMENT,
    // the tags (opt-in): the mp4 muxer writes keys of its own only with use_metadata_tags; the last -movflags wins, so
    // faststart is named again
    ...(tags.length ? ['-movflags', '+faststart+use_metadata_tags', ...tags.flatMap(([k, v]) => ['-metadata', `${k}=${v}`])] : []),
  ];
  const masterArgs = o.masterPartialFile
    ? [
        ...atrim,
        ...ENCODE_PRESETS['master-prores@1.0.0'].args,
        '-r',
        String(timeline.fps),
        ...(mix ? (ENCODE_PRESETS['master-prores@1.0.0'].audioArgs ?? []) : ['-an']),
        '-t',
        timeline.duration.toFixed(6),
        '-metadata',
        FILM_COMMENT,
        '-f',
        'mov',
      ]
    : undefined;
  const audioMap = mix ? ['-map', `${shotFiles.length}:a`] : [];
  const args = [
    ...shotFiles.flatMap((f) => ['-i', f]),
    ...(mix ? ['-i', audio.file] : []),
    '-filter_complex_script',
    o.graphFile,
    '-map',
    `[${masterArgs ? FILM_OUT : o.graphOut}]`,
    ...audioMap,
    ...encoderArgs,
    o.partialFile,
    ...(masterArgs ? ['-map', `[${MASTER_OUT}]`, ...audioMap, ...masterArgs, o.masterPartialFile!] : []),
  ];
  return {
    args,
    encoding: {
      video,
      audio: mix ? 'audio-aac@1.0.0' : null,
      encoderArgs,
      ...(tags.length ? { tags: Object.fromEntries(tags) } : {}),
      ...(masterArgs ? { master: { preset: 'master-prores@1.0.0' as const, encoderArgs: masterArgs } } : {}),
    },
  };
}

/** Where the master is encoded before it is renamed into place (a `.partial.mp4` name: the run's temp sweep knows it). */
export const masterPartialOf = (masterFile: string) => `${masterFile}.partial.mp4`;

export async function composeFilm(opts: ComposeOptions): Promise<{ file: string; seconds: number; ffmpegLog: string; encoding: FilmEncoding; master?: string }> {
  const { timeline, shotFiles, outFile, log } = opts;
  const audio = audioSourceOf(opts);
  if (shotFiles.length !== timeline.shots.length) throw new Error('shot file count does not match timeline');
  for (const f of [...shotFiles, ...(audio.kind === 'mix' ? [audio.file] : [])]) if (!fs.existsSync(f)) throw new Error(`missing input ${f}`);
  if (opts.master && path.resolve(opts.master.file) === path.resolve(outFile)) throw new Error('composeFilm: the master cannot be the film');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const { graph: filmGraph, out } = buildVideoGraph(timeline, opts.size, opts.subtitlesFile, opts.color);
  // with a master, the composed picture is split after its last filter: the film's encoder gets the same frames
  const graph = opts.master ? `${filmGraph};\n[${out}]split=2[${FILM_OUT}][${MASTER_OUT}]` : filmGraph;
  const graphFile = outFile.replace(/\.mp4$/, '.filtergraph.txt');
  fs.writeFileSync(graphFile, graph);
  const t0 = Date.now();
  const tmp = outFile.replace(/\.mp4$/, '.partial.mp4');
  const masterTmp = opts.master ? masterPartialOf(opts.master.file) : undefined;
  if (opts.master) fs.mkdirSync(path.dirname(opts.master.file), { recursive: true });
  const { args, encoding } = composeArgs({
    timeline,
    shotFiles,
    encode: opts.encode,
    audio,
    graphFile,
    graphOut: out,
    partialFile: tmp,
    metadata: opts.metadata,
    ...(masterTmp ? { masterPartialFile: masterTmp } : {}),
  });
  let r: Awaited<ReturnType<typeof ffmpeg>>;
  try {
    r = await ffmpeg(args);
    fs.renameSync(tmp, outFile);
    if (opts.master && masterTmp) fs.renameSync(masterTmp, opts.master.file);
  } catch (e) {
    // the master's partial is never left behind by a failed encode (a ProRes partial can be a gigabyte, and the run's
    // sweep of temporary files finds it only at the next run): the caller makes the film without the master
    if (masterTmp)
      try {
        fs.rmSync(masterTmp, { force: true });
      } catch {
        // not a file (nothing ffmpeg wrote): left as it is, and the encode's own error is the one reported
      }
    throw e;
  }
  const seconds = (Date.now() - t0) / 1000;
  log.info('film composed', {
    file: outFile,
    seconds,
    ...(audio.kind === 'none' ? { audio: `none (${audio.reason})` } : {}),
    ...(encoding.tags ? { tags: Object.keys(encoding.tags).length } : {}),
    ...(opts.master ? { master: opts.master.file } : {}),
  });
  return { file: outFile, seconds, ffmpegLog: r.stderr, encoding, ...(opts.master ? { master: opts.master.file } : {}) };
}
