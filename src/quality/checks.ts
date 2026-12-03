/**
 * Quality Control. Every check inspects real artifacts (files on disk, the
 * decoded video, the measured audio) — nothing is inferred from the spec
 * alone. A film is only "ready" when no check fails.
 */
import fs from 'node:fs';
import type { ProductionSpec } from '../core/schema.js';
import type { Timeline } from '../core/timeline.js';
import { sampleTrack } from '../core/math.js';
import { safeArea, mix as MIX } from '../core/style.js';
import { readLog } from '../core/logger.js';
import { parseRate, probe, run } from '../rendering/ffmpeg.js';
import type { LayoutBox } from '../editing/subtitles.js';
import type { Cue } from '../audio/mixer.js';
import type { PlacedLine } from '../audio/narration.js';
import { measureLoudness } from '../audio/mixer.js';

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  data?: Record<string, unknown>;
}

export interface QcInputs {
  spec: ProductionSpec;
  timeline: Timeline;
  finalFile: string;
  shotFiles: string[];
  layout: LayoutBox[];
  cueSheet: { duration: number; lines: PlacedLine[]; cues: Cue[] };
  logFiles: string[];
}

const ok = (id: string, title: string, detail: string, data?: Record<string, unknown>): CheckResult => ({ id, title, status: 'pass', detail, data });
const warn = (id: string, title: string, detail: string, data?: Record<string, unknown>): CheckResult => ({ id, title, status: 'warn', detail, data });
const fail = (id: string, title: string, detail: string, data?: Record<string, unknown>): CheckResult => ({ id, title, status: 'fail', detail, data });

/** Time windows where uniform (white/black) frames are intentional: flashes and fades at ≥95%. */
export function intentionalUniformWindows(spec: ProductionSpec, timeline: Timeline): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  spec.shots.forEach((shot, i) => {
    const ts = timeline.shots[i];
    let open: number | null = null;
    for (let f = 0; f <= ts.frames; f++) {
      const t = f / timeline.fps;
      const v = Math.max(shot.tracks['post.flash'] ? sampleTrack(shot.tracks['post.flash'], t) : 0, shot.tracks['post.fade'] ? sampleTrack(shot.tracks['post.fade'], t) : 0);
      if (v >= 0.6 && open === null) open = ts.start + t;
      if ((v < 0.6 || f === ts.frames) && open !== null) {
        out.push([open - 0.1, ts.start + t + 0.15]);
        open = null;
      }
    }
  });
  return out;
}

async function frameStats(file: string): Promise<Array<{ t: number; yavg: number; ymin: number; ymax: number }>> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-an', '-vf', 'scale=135:240,signalstats,metadata=print:file=-', '-f', 'null', '-'], { allowFail: true });
  const frames: Array<{ t: number; yavg: number; ymin: number; ymax: number }> = [];
  let cur: { t: number; yavg: number; ymin: number; ymax: number } | null = null;
  for (const line of r.stdout.split('\n')) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m) {
      if (cur) frames.push(cur);
      cur = { t: Number(m[1]), yavg: 0, ymin: 0, ymax: 0 };
      continue;
    }
    const kv = /lavfi\.signalstats\.(YAVG|YMIN|YMAX)=([\d.]+)/.exec(line);
    if (kv && cur) cur[kv[1].toLowerCase() as 'yavg' | 'ymin' | 'ymax'] = Number(kv[2]);
  }
  if (cur) frames.push(cur);
  return frames;
}

async function audioEnvelope(file: string, fps: number): Promise<Array<{ t: number; rms: number }>> {
  const spf = Math.round(48000 / fps);
  const r = await run(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', `aresample=48000,asetnsamples=n=${spf}:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`, '-f', 'null', '-'],
    { allowFail: true },
  );
  const out: Array<{ t: number; rms: number }> = [];
  let t = 0;
  for (const line of r.stdout.split('\n')) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m) t = Number(m[1]);
    const v = /RMS_level=(-?[\d.]+|-inf)/.exec(line);
    if (v) out.push({ t, rms: v[1] === '-inf' ? -120 : Number(v[1]) });
  }
  return out;
}

export async function runChecks(q: QcInputs): Promise<CheckResult[]> {
  const { spec, timeline } = q;
  const results: CheckResult[] = [];
  const fps = spec.format.fps;
  const frame = 1 / fps;

  // 1. all shots rendered with the expected frame count
  {
    const problems: string[] = [];
    for (const [i, f] of q.shotFiles.entries()) {
      if (!fs.existsSync(f)) {
        problems.push(`${timeline.shots[i].id}: missing`);
        continue;
      }
      const p = await probe(f);
      const v = p.streams.find((s) => s.codec_type === 'video');
      const n = Number(v?.nb_frames ?? 0);
      if (n !== timeline.shots[i].renderFrames) problems.push(`${timeline.shots[i].id}: ${n} frames, expected ${timeline.shots[i].renderFrames}`);
    }
    results.push(problems.length ? fail('shots', 'All shots rendered', problems.join('; ')) : ok('shots', 'All shots rendered', `${q.shotFiles.length}/${timeline.shots.length} shots with exact frame counts`));
  }

  // 2. container / stream format
  if (!fs.existsSync(q.finalFile)) {
    results.push(fail('final-exists', 'Final MP4 exists', `missing ${q.finalFile}`));
    return results;
  }
  const p = await probe(q.finalFile);
  const v = p.streams.find((s) => s.codec_type === 'video');
  const a = p.streams.find((s) => s.codec_type === 'audio');
  {
    const issues: string[] = [];
    if (!v) issues.push('no video stream');
    if (!a) issues.push('no audio stream');
    if (v) {
      if (v.codec_name !== 'h264') issues.push(`video codec ${v.codec_name}`);
      if (v.width !== spec.format.width || v.height !== spec.format.height) issues.push(`resolution ${v.width}x${v.height}`);
      if (Math.abs(parseRate(v.r_frame_rate) - fps) > 0.01 || Math.abs(parseRate(v.avg_frame_rate) - fps) > 0.01) issues.push(`frame rate ${v.r_frame_rate}/${v.avg_frame_rate}`);
      if (v.pix_fmt !== 'yuv420p') issues.push(`pix_fmt ${v.pix_fmt}`);
      if (v.sample_aspect_ratio && v.sample_aspect_ratio !== '1:1') issues.push(`SAR ${v.sample_aspect_ratio}`);
    }
    if (a) {
      if (a.codec_name !== 'aac') issues.push(`audio codec ${a.codec_name}`);
      if (a.sample_rate !== '48000') issues.push(`audio rate ${a.sample_rate}`);
      if (a.channels !== 2) issues.push(`channels ${a.channels}`);
    }
    results.push(
      issues.length
        ? fail('format', 'Delivery format (H.264/AAC, 1080x1920, 30 fps, 9:16)', issues.join('; '))
        : ok('format', 'Delivery format (H.264/AAC, 1080x1920, 30 fps, 9:16)', `h264 ${v!.profile} ${v!.width}x${v!.height} ${v!.r_frame_rate} ${v!.pix_fmt} SAR ${v!.sample_aspect_ratio ?? '1:1'} DAR ${v!.display_aspect_ratio ?? '9:16'}; aac ${a!.sample_rate} Hz ${a!.channels} ch`, {
            video: v,
            audio: a,
          }),
    );
  }

  // 3. duration
  const vDur = Number(v?.duration ?? p.format.duration ?? 0);
  const aDur = Number(a?.duration ?? 0);
  {
    const inRange = vDur >= spec.format.minDuration && vDur <= spec.format.maxDuration;
    const matches = Math.abs(vDur - timeline.duration) <= frame + 1e-3;
    results.push(
      inRange && matches
        ? ok('duration', 'Duration', `${vDur.toFixed(3)} s (target ${spec.format.minDuration}–${spec.format.maxDuration} s, timeline ${timeline.duration.toFixed(3)} s)`)
        : fail('duration', 'Duration', `${vDur.toFixed(3)} s; timeline ${timeline.duration.toFixed(3)} s; allowed ${spec.format.minDuration}–${spec.format.maxDuration} s`),
    );
  }

  // 4. full decode — the file must play from start to end without decoder errors
  {
    const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-v', 'error', '-i', q.finalFile, '-f', 'null', '-'], { allowFail: true });
    const cnt = await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', q.finalFile]);
    const decoded = Number(cnt.stdout.trim());
    const errs = r.stderr.trim();
    results.push(
      r.code === 0 && !errs && decoded === timeline.totalFrames
        ? ok('decode', 'Playable: full decode without errors', `${decoded} frames decoded, 0 errors`)
        : fail('decode', 'Playable: full decode without errors', `exit ${r.code}, decoded ${decoded}/${timeline.totalFrames}; ${errs.slice(0, 400)}`),
    );
  }

  // 5. A/V alignment at container level
  {
    const vs = Number(v?.start_time ?? 0);
    const as = Number(a?.start_time ?? 0);
    const diff = Math.abs(vDur - aDur);
    results.push(
      Math.abs(vs) < 0.001 && Math.abs(as) < 0.03 && diff <= 0.05
        ? ok('av-container', 'Audio/video stream alignment', `start video ${vs.toFixed(3)} s / audio ${as.toFixed(3)} s; durations differ by ${(diff * 1000).toFixed(0)} ms`)
        : fail('av-container', 'Audio/video stream alignment', `start v=${vs} a=${as}; durations v=${vDur} a=${aDur}`),
    );
  }

  // 6. black / uniform frames (allowing intentional flashes and fades)
  const allowed = intentionalUniformWindows(spec, timeline);
  const inAllowed = (t: number) => allowed.some(([s, e]) => t >= s && t <= e);
  const stats = await frameStats(q.finalFile);
  {
    const black = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', q.finalFile, '-an', '-vf', 'blackdetect=d=0.2:pix_th=0.05:pic_th=0.98', '-f', 'null', '-'], { allowFail: true });
    const segs = [...black.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const unexpected = segs.filter(([s, e]) => !inAllowed(s) || !inAllowed(e));
    const flat = stats.filter((f) => f.ymax - f.ymin < 6 && !inAllowed(f.t));
    if (unexpected.length || flat.length)
      results.push(fail('blank-frames', 'No black or empty frames', `black segments: ${JSON.stringify(unexpected)}; uniform frames outside intentional flashes/fades: ${flat.length} (first at ${flat[0]?.t ?? '-'} s)`));
    else
      results.push(
        ok('blank-frames', 'No black or empty frames', `0 black segments ≥0.2 s, 0 uniform frames outside ${allowed.length} intentional flash/fade window(s)`, {
          intentional: allowed.map(([s, e]) => [Number(s.toFixed(2)), Number(e.toFixed(2))]),
          darkestFrameYavg: Math.min(...stats.map((s) => s.yavg)),
        }),
      );
  }

  // 7. loudness of the delivered file
  {
    const L = await measureLoudness(q.finalFile);
    const dI = Math.abs(L.integrated - MIX.targetLufs);
    const status: CheckStatus = dI <= 1.5 && L.truePeak <= -0.5 ? 'pass' : dI <= 3 && L.truePeak <= 0 ? 'warn' : 'fail';
    results.push({ id: 'loudness', title: 'Loudness (EBU R128, target −14 LUFS)', status, detail: `${L.integrated} LUFS integrated, peak ${L.truePeak} dBFS`, data: L });
  }

  // 8. sound events anchored to the picture (structural sync)
  {
    const issues: string[] = [];
    for (const c of q.cueSheet.cues) {
      if (c.start < -1e-6 || c.start > timeline.duration) issues.push(`${c.kind}:${c.id} starts at ${c.start.toFixed(2)} outside film`);
      if (c.shotId) {
        const ts = timeline.shots.find((s) => s.id === c.shotId)!;
        if (c.start < ts.start - 1e-6 || c.start > ts.end + ts.handle + 1e-6) issues.push(`${c.kind}:${c.id} not inside its shot ${c.shotId}`);
      }
    }
    const lines = q.cueSheet.lines;
    for (let i = 1; i < lines.length; i++) if (lines[i].start < lines[i - 1].end) issues.push(`narration ${lines[i - 1].lineId} overlaps ${lines[i].lineId}`);
    const lastEnd = Math.max(...lines.map((l) => l.end));
    if (lastEnd > timeline.duration) issues.push(`narration runs past film end (${lastEnd.toFixed(2)} s)`);
    results.push(
      issues.length
        ? fail('av-structural', 'Sound events anchored to shots', issues.join('; '))
        : ok('av-structural', 'Sound events anchored to shots', `${q.cueSheet.cues.length} cues inside their shots; ${lines.length} narration lines without overlap`),
    );
  }

  // 9. measured sync: the brightest light-onset in the picture vs the strongest audio onset near it
  {
    const climax = spec.shots.findIndex((s) => s.tracks['post.flash'] && s.audio.sfx.some((c) => c.id === 'impact-boom'));
    if (climax >= 0) {
      const ts = timeline.shots[climax];
      const boom = spec.shots[climax].audio.sfx.find((c) => c.id === 'impact-boom')!;
      const centre = ts.start + boom.at;
      const env = await audioEnvelope(q.finalFile, fps);
      const win = (x: { t: number }) => x.t >= centre - 0.8 && x.t <= centre + 0.8;
      let bestV = { t: 0, d: -1 };
      for (let i = 1; i < stats.length; i++) if (win(stats[i]) && stats[i].yavg - stats[i - 1].yavg > bestV.d) bestV = { t: stats[i].t, d: stats[i].yavg - stats[i - 1].yavg };
      let bestA = { t: 0, d: -1e9 };
      for (let i = 1; i < env.length; i++) if (win(env[i]) && env[i].rms - env[i - 1].rms > bestA.d) bestA = { t: env[i].t, d: env[i].rms - env[i - 1].rms };
      // the flash ramps over several frames (easeInExpo); compare audio onset to the visual ramp
      const ramp = stats.filter((s) => s.t >= centre - 0.5 && s.t <= centre + 0.3);
      const peakT = ramp.reduce((m, s) => (s.yavg > m.yavg ? s : m), ramp[0] ?? { t: centre, yavg: 0 }).t;
      const offset = bestA.t - bestV.t;
      const offsetFrames = Math.round(offset * fps);
      const status: CheckStatus = Math.abs(offsetFrames) <= 3 ? 'pass' : Math.abs(offsetFrames) <= 6 ? 'warn' : 'fail';
      results.push({
        id: 'av-measured',
        title: 'Measured A/V sync at the climax (light onset vs. impact)',
        status,
        detail: `visual onset ${bestV.t.toFixed(3)} s (peak ${peakT.toFixed(3)} s), audio onset ${bestA.t.toFixed(3)} s → offset ${offsetFrames} frame(s)`,
        data: { visual: bestV, audio: bestA, offsetSeconds: offset },
      });
    } else results.push(warn('av-measured', 'Measured A/V sync', 'no flash+impact event in this film to measure against'));
  }

  // 10. text inside platform safe area, captions never overlapping each other
  {
    const out = q.layout.filter((b) => b.x < safeArea.left - 0.5 || b.x + b.w > safeArea.right + 0.5 || b.y < safeArea.top - 0.5 || b.y + b.h > safeArea.bottom + 0.5);
    const caps = q.layout.filter((b) => b.kind === 'caption').sort((x, y) => x.start - y.start);
    const overlaps = caps.filter((c, i) => i > 0 && c.start < caps[i - 1].end - 1e-3);
    results.push(
      out.length || overlaps.length
        ? fail('safe-area', 'Captions and graphics inside safe area', `${out.length} box(es) outside: ${out.map((b) => `${b.kind} "${b.text}" [${b.x.toFixed(0)},${b.y.toFixed(0)},${b.w.toFixed(0)}x${b.h.toFixed(0)}]`).join('; ')}; ${overlaps.length} caption overlap(s)`)
        : ok('safe-area', 'Captions and graphics inside safe area', `${q.layout.length} text boxes inside [${safeArea.left},${safeArea.top}]–[${safeArea.right},${safeArea.bottom}]; ${caps.length} captions, no overlaps`),
    );
  }

  // 11. render / pipeline logs
  {
    const errors = q.logFiles.flatMap((f) => readLog(f)).filter((r) => r.level === 'error');
    results.push(errors.length ? fail('logs', 'No errors in render logs', `${errors.length} error record(s): ${errors.slice(0, 3).map((e) => e.msg + ' ' + JSON.stringify(e.data ?? {})).join(' | ')}`) : ok('logs', 'No errors in render logs', `${q.logFiles.length} log file(s) scanned`));
  }

  // 12. narration provenance (honesty: scratch TTS is never presented as final)
  {
    const lines = q.cueSheet.lines;
    const providers = [...new Set(lines.map((l) => l.provider))];
    const production = lines.length > 0 && lines.every((l) => l.production);
    results.push(
      production
        ? ok('narration', 'Narration is production audio', `providers: ${providers.join(', ')}`)
        : warn('narration', 'Narration is production audio', `SCRATCH narration (${providers.join(', ')}). Replace with recorded or approved TTS voice before publishing.`),
    );
  }
  return results;
}

export function overallStatus(results: CheckResult[]): CheckStatus {
  if (results.some((r) => r.status === 'fail')) return 'fail';
  if (results.some((r) => r.status === 'warn')) return 'warn';
  return 'pass';
}
