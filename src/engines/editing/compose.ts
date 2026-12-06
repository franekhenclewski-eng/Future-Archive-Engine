/**
 * Final composition with FFmpeg:
 *   shot intermediates → cuts (concat) / transitions (xfade over tail handles)
 *   → burned-in captions & archive graphics (libass, bundled fonts)
 *   → soundtrack mux → H.264 High / AAC-LC MP4, 1080x1920, 30 fps, faststart.
 *
 * The graph is generated from the timeline, so the film length always equals
 * the sum of shot durations (see src/core/timeline.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Timeline } from '../../core/timeline.js';
import type { Logger } from '../../core/logger.js';
import { paths } from '../../core/paths.js';
import { ffmpeg } from '../../lib/media/ffmpeg.js';
import { DELIVERY_AUDIO_ARGS, DELIVERY_VIDEO_ARGS, REVIEW_VIDEO_ARGS, deliveryColorFilter, type DeliveryColor } from '../../lib/media/encoding.js';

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

export async function composeFilm(opts: {
  timeline: Timeline;
  shotFiles: string[];
  audioFile: string;
  subtitlesFile?: string;
  outFile: string;
  size: { width: number; height: number };
  /** delivery (final quality, default) or review (drafts and previews: fast preset, see REVIEW_VIDEO_ARGS) */
  encode?: 'delivery' | 'review';
  /** delivery colour pipeline (encoding.ts DELIVERY_COLORS); legacy when absent */
  color?: DeliveryColor;
  log: Logger;
}): Promise<{ file: string; seconds: number; ffmpegLog: string }> {
  const { timeline, shotFiles, audioFile, outFile, log } = opts;
  if (shotFiles.length !== timeline.shots.length) throw new Error('shot file count does not match timeline');
  for (const f of [...shotFiles, audioFile]) if (!fs.existsSync(f)) throw new Error(`missing input ${f}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const { graph, out } = buildVideoGraph(timeline, opts.size, opts.subtitlesFile, opts.color);
  const graphFile = outFile.replace(/\.mp4$/, '.filtergraph.txt');
  fs.writeFileSync(graphFile, graph);
  const inputs = shotFiles.flatMap((f) => ['-i', f]);
  const ai = shotFiles.length;
  const t0 = Date.now();
  const tmp = outFile.replace(/\.mp4$/, '.partial.mp4');
  const r = await ffmpeg([
    ...inputs,
    '-i',
    audioFile,
    '-filter_complex_script',
    graphFile,
    '-map',
    `[${out}]`,
    '-map',
    `${ai}:a`,
    '-af',
    `atrim=0:${timeline.duration.toFixed(6)},asetpts=PTS-STARTPTS`,
    ...(opts.encode === 'review' ? REVIEW_VIDEO_ARGS : DELIVERY_VIDEO_ARGS),
    '-r',
    String(timeline.fps),
    ...DELIVERY_AUDIO_ARGS,
    '-t',
    timeline.duration.toFixed(6),
    '-metadata',
    'comment=Produced with Future Archive Engine',
    tmp,
  ]);
  fs.renameSync(tmp, outFile);
  const seconds = (Date.now() - t0) / 1000;
  log.info('film composed', { file: outFile, seconds });
  return { file: outFile, seconds, ffmpegLog: r.stderr };
}
