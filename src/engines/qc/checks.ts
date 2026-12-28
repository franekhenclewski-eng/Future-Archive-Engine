/**
 * Quality Control. Every check inspects real artifacts (files on disk, the
 * decoded video, the measured audio) — nothing is inferred from the spec
 * alone. Technical status (PASS/WARN/FAIL) and production readiness are reported
 * separately; see productionBlockers().
 */
import fs from 'node:fs';
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import { sampleTrack } from '../../core/math.js';
import { safeArea, mix as MIX } from '../../core/style.js';
import { readLog } from '../../core/logger.js';
import { outputTail } from '../../core/paths.js';
import { ffmpegBin, parseRate, run } from '../../lib/media/ffmpeg.js';
import type { LayoutBox } from '../editing/index.js';
import { type Cue, type PlacedLine, measureLoudness, PRODUCTION_TIERS } from '../audio/index.js';
import { spawn } from 'node:child_process';
/** Feet on the ground, per shot: the QC stage calls it with the run's shot states. */
export { footContactCheck, footContactIssues, type FootContactStates } from './foot-contact-check.js';
import {
  captionSyncIssues,
  centreClipped,
  classifyNarrationLine,
  deadAir,
  EXPOSURE_ACCEPTED,
  exposureVerdict,
  framingIssues,
  lumaStats,
  pickSubject,
  subjectWindow,
  type CharacterViewSample,
  type LumaStats,
  type SubjectStats,
} from './analysis.js';
import type { Critique } from '../story/index.js';
import { offline } from '../../core/config.js';
import { validateVideo, type VideoCheckId } from './video.js';

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  data?: Record<string, unknown>;
  /** A WARN that still blocks *production readiness* (e.g. scratch narration). Every FAIL blocks. */
  blocksProduction?: boolean;
}

export interface QcInputs {
  spec: ProductionSpec;
  timeline: Timeline;
  finalFile: string;
  shotFiles: string[];
  layout: LayoutBox[];
  cueSheet: { duration: number; lines: PlacedLine[]; cues: Cue[] };
  logFiles: string[];
  /** per-shot render state of this quality (scene diagnostics, character framing samples) */
  shotStates?: Record<
    string,
    {
      backend?: string;
      scene?: { meshes: number; unknownTracks: string[]; runtimeErrors: string[] };
      framing?: CharacterViewSample[];
      frameSet?: { rendered?: number; count?: number; nondeterministic?: number[] };
    }
  >;
  /** story critique of the spec */
  critique?: Critique;
  /** the preset the film was encoded with (default delivery-h264@1.0.0; review-h264@1.0.0 expects the same file) */
  preset?: 'delivery-h264@1.0.0' | 'review-h264@1.0.0';
  /**
   * The film's soundtrack. Absent or present: the mix. `present: false` is a film made with `--audio none`: the format
   * check expects no audio stream, and every check of the sound becomes a blocking WARN "not applicable".
   */
  audio?: { present: boolean; reason?: string };
  /** the `fae_*` tags the film must carry with these values (its spec opted in); absent: the comment alone (sidecar only) */
  tags?: Record<string, string>;
  /** the run's quality and what it used that is not what was asked for: the `downgrades` check (absent: no such check) */
  downgrades?: { quality: 'final' | 'high' | 'preview' | 'draft'; list: QcDowngrade[] };
}

/**
 * Something a run used that is not what was asked for: the pipeline's Downgrade (src/pipeline/production.ts), which
 * this engine knows only by its shape (docs/production/adr/ADR-042-quality-downgrades-metadata.md).
 */
export interface QcDowngrade {
  kind: string;
  subject?: string;
  requested: string;
  used: string;
  reason: string;
}

/** The downgrades that block production readiness at final quality (a final film made other than asked for). */
export const DOWNGRADES_BLOCKING_AT_FINAL: readonly string[] = Object.freeze(['backend-fallback', 'narration-scratch', 'audio-none']);

/**
 * The `downgrades` check: PASS when the run used what was asked for, and also when the only downgrade is the tier
 * itself (a draft is a draft: the tier is already a context blocker of the report), so a film made as declared keeps
 * its verdict; otherwise WARN, naming each one, and blocking at final for a backend fallback, a scratch voice or a film
 * without sound.
 */
export function downgradesCheck(quality: string, list: readonly QcDowngrade[]): CheckResult {
  const title = 'Downgrades (what the run used that is not what was asked for)';
  const data = { quality, downgrades: list.map((d) => ({ ...d })) };
  if (!list.length) return ok('downgrades', title, 'none: the film was made as asked', data);
  const others = list.filter((d) => d.kind !== 'quality-tier');
  const tier = list.some((d) => d.kind === 'quality-tier');
  if (!others.length) return ok('downgrades', title, `${quality} tier only (a context blocker: not a delivery render)`, data);
  const said = others.map((d) => `${d.kind}${d.subject ? ` ${d.subject}` : ''}: ${d.requested} → ${d.used} (${d.reason})`).join('; ');
  const blocks = quality === 'final' && others.some((d) => DOWNGRADES_BLOCKING_AT_FINAL.includes(d.kind));
  return warn('downgrades', title, `${said}${tier ? `; and the ${quality} tier` : ''}`, data, blocks);
}

/** Decode the given frames of a video as small 8-bit luma images (108x192). */
/** Size of the decoded luma samples (exposure and subject-window analysis). */
const LUMA_W = 108;
const LUMA_H = 192;

export function sampleLuma(file: string, frames: number[]): Promise<Map<number, Uint8Array>> {
  const W = LUMA_W;
  const H = LUMA_H;
  const wanted = [...new Set(frames)].sort((a, b) => a - b);
  if (!wanted.length) return Promise.resolve(new Map());
  const select = wanted.map((f) => `eq(n\\,${f})`).join('+');
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-nostdin', '-i', file, '-an', '-vf', `select='${select}',scale=${W}:${H},format=gray`, '-vsync', '0', '-f', 'rawvideo', '-']);
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg luma sampling failed: ${outputTail(err, 500)}`));
      const buf = Buffer.concat(chunks);
      const out = new Map<number, Uint8Array>();
      for (let i = 0, o = 0; o + W * H <= buf.length && i < wanted.length; i++, o += W * H) out.set(wanted[i], new Uint8Array(buf.subarray(o, o + W * H)));
      resolve(out);
    });
  });
}

const ok = (id: string, title: string, detail: string, data?: Record<string, unknown>): CheckResult => ({ id, title, status: 'pass', detail, data });
const warn = (id: string, title: string, detail: string, data?: Record<string, unknown>, blocksProduction = false): CheckResult => ({ id, title, status: 'warn', detail, data, blocksProduction });
const fail = (id: string, title: string, detail: string, data?: Record<string, unknown>): CheckResult => ({ id, title, status: 'fail', detail, data });

/**
 * A warning when a selected-frame re-render (`render --shot S --frames a-b`) drew a frame differently from its record
 * (ShotFrameSet.nondeterministic): the effect that did it is still in the film, whichever render of the shot it uses.
 * null when no shot has such a frame.
 */
export function determinismCheck(states: NonNullable<QcInputs['shotStates']>): CheckResult | null {
  const shots = Object.entries(states).filter(([, s]) => s.frameSet?.nondeterministic?.length);
  if (!shots.length) return null;
  const detail = shots.map(([id, s]) => {
    const f = s.frameSet!;
    const whole = f.rendered !== undefined && f.rendered === f.count;
    return `${id}: frame(s) ${f.nondeterministic!.join(', ')} drew differently when rendered again (${whole ? 'every frame of the shot was rendered again' : 'the other frames are of the earlier render'})`;
  });
  return warn('frames-deterministic', 'A frame rendered again shows the same picture', detail.join('; '), { shots: Object.fromEntries(shots.map(([id, s]) => [id, s.frameSet!.nondeterministic])) });
}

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
    [
      '-hide_banner',
      '-nostats',
      '-i',
      file,
      '-vn',
      '-af',
      `aresample=48000,asetnsamples=n=${spf}:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
      '-f',
      'null',
      '-',
    ],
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
      // the intermediate's frame count as its container records it (validateVideo, no decode)
      const shot = await validateVideo(f, { preset: 'intermediate@1.0.0', frames: timeline.shots[i].renderFrames }, { decode: 'none' });
      const n = Number(shot.facts.video?.nb_frames ?? 0);
      if (n !== timeline.shots[i].renderFrames) problems.push(`${timeline.shots[i].id}: ${n} frames, expected ${timeline.shots[i].renderFrames}`);
    }
    results.push(
      problems.length ? fail('shots', 'All shots rendered', problems.join('; ')) : ok('shots', 'All shots rendered', `${q.shotFiles.length}/${timeline.shots.length} shots with exact frame counts`),
    );
  }

  // 2. container / stream format
  if (!fs.existsSync(q.finalFile)) {
    results.push(fail('final-exists', 'Final MP4 exists', `missing ${q.finalFile}`));
    return results;
  }
  // one validation of the film (validateVideo) gives the facts of the format, duration, decode and container checks;
  // each keeps its own rule, and the decode is the one QC has always run
  const silent = q.audio?.present === false;
  const notApplicable = (id: string, title: string) => warn(id, title, `not applicable: no audio (${q.audio?.reason ?? 'no soundtrack'})`, undefined, true);
  const film = await validateVideo(
    q.finalFile,
    {
      preset: q.preset ?? 'delivery-h264@1.0.0',
      width: spec.format.width,
      height: spec.format.height,
      fps,
      duration: timeline.duration,
      durationRange: { min: spec.format.minDuration, max: spec.format.maxDuration },
      frames: timeline.totalFrames,
      audio: silent ? 'none' : 'mix',
      color: spec.delivery?.color,
      ...(q.tags && Object.keys(q.tags).length ? { tags: q.tags } : {}),
    },
    { decode: 'qc' },
  );
  const v = film.facts.video;
  const a = film.facts.audio[0];
  {
    // the title states the format this film is checked against (its spec), never a fixed one
    const { width: W, height: H } = spec.format;
    const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
    const g = gcd(W, H) || 1;
    const title = silent ? `Delivery format (H.264, no audio, ${W}x${H}, ${fps} fps, ${W / g}:${H / g})` : `Delivery format (H.264/AAC, ${W}x${H}, ${fps} fps, ${W / g}:${H / g})`;
    const issues: string[] = [];
    if (!v) issues.push('no video stream');
    if (!a && !silent) issues.push('no audio stream');
    if (a && silent) issues.push(`${film.facts.audio.length} audio stream(s) in a film made without audio`);
    if (v) {
      if (v.codec_name !== 'h264') issues.push(`video codec ${v.codec_name}`);
      if (v.width !== spec.format.width || v.height !== spec.format.height) issues.push(`resolution ${v.width}x${v.height}`);
      if (Math.abs(parseRate(v.r_frame_rate) - fps) > 0.01 || Math.abs(parseRate(v.avg_frame_rate) - fps) > 0.01) issues.push(`frame rate ${v.r_frame_rate}/${v.avg_frame_rate}`);
      if (v.pix_fmt !== 'yuv420p') issues.push(`pix_fmt ${v.pix_fmt}`);
      if (v.sample_aspect_ratio && v.sample_aspect_ratio !== '1:1') issues.push(`SAR ${v.sample_aspect_ratio}`);
    }
    if (a && !silent) {
      if (a.codec_name !== 'aac') issues.push(`audio codec ${a.codec_name}`);
      if (a.sample_rate !== '48000') issues.push(`audio rate ${a.sample_rate}`);
      if (a.channels !== 2) issues.push(`channels ${a.channels}`);
    }
    results.push(
      issues.length
        ? fail('format', title, issues.join('; '))
        : ok(
            'format',
            title,
            `h264 ${v!.profile} ${v!.width}x${v!.height} ${v!.r_frame_rate} ${v!.pix_fmt} SAR ${v!.sample_aspect_ratio ?? '1:1'} DAR ${v!.display_aspect_ratio ?? '9:16'}; ${silent ? `no audio (${q.audio?.reason ?? 'no soundtrack'})` : `aac ${a!.sample_rate} Hz ${a!.channels} ch`}`,
            {
              video: v,
              audio: a,
            },
          ),
    );
  }

  // 3. duration
  const vDur = Number(v?.duration ?? film.facts.format?.duration ?? 0);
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

  // 4. full decode — the file must play from start to end without decoder errors (QC's own decode command and count,
  //    run by validateVideo in its `qc` mode: `ffmpeg -v error -i <film> -f null -` and ffprobe -count_frames on v:0)
  {
    const d = film.facts.decode;
    const code = d?.code ?? -1;
    const decoded = d?.videoFrames ?? 0;
    const errs = d ? d.stderr : 'no readable video stream to decode';
    results.push(
      code === 0 && !errs && decoded === timeline.totalFrames
        ? ok('decode', 'Playable: full decode without errors', `${decoded} frames decoded, 0 errors`)
        : fail('decode', 'Playable: full decode without errors', `exit ${code}, decoded ${decoded}/${timeline.totalFrames}; ${errs.slice(0, 400)}`),
    );
  }

  // 5. A/V alignment at container level
  if (silent) results.push(notApplicable('av-container', 'Audio/video stream alignment'));
  else {
    const vs = Number(v?.start_time ?? 0);
    const as = Number(a?.start_time ?? 0);
    const diff = Math.abs(vDur - aDur);
    results.push(
      Math.abs(vs) < 0.001 && Math.abs(as) < 0.03 && diff <= 0.05
        ? ok('av-container', 'Audio/video stream alignment', `start video ${vs.toFixed(3)} s / audio ${as.toFixed(3)} s; durations differ by ${(diff * 1000).toFixed(0)} ms`)
        : fail('av-container', 'Audio/video stream alignment', `start v=${vs} a=${as}; durations v=${vDur} a=${aDur}`),
    );
  }

  // 5b. the file as its preset and the spec declare it (validateVideo): never blocking, and PASS with the detail when
  //     the file matches its declared configuration, so a film made as declared keeps its verdict; WARN only on a
  //     mismatch (or when a check could not run)
  {
    const declared = (id: VideoCheckId, check: string, title: string) => {
      const c = film.checks.find((x) => x.id === id)!;
      results.push(c.status === 'pass' ? ok(check, title, c.detail) : warn(check, title, c.status === 'skipped' ? `not checked: ${c.detail}` : c.detail));
    };
    declared('faststart', 'faststart', 'Faststart (moov before mdat)');
    declared('colour', 'colour', 'Colour tags match the declared colour pipeline');
    declared('metadata', 'metadata', 'Metadata tags as declared');
  }

  // 5c. downgrades: what the run used that is not what was asked for (only when the run says what it used)
  if (q.downgrades) results.push(downgradesCheck(q.downgrades.quality, q.downgrades.list));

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
      results.push(
        fail(
          'blank-frames',
          'No black or empty frames',
          `black segments: ${JSON.stringify(unexpected)}; uniform frames outside intentional flashes/fades: ${flat.length} (first at ${flat[0]?.t ?? '-'} s)`,
        ),
      );
    else
      results.push(
        ok('blank-frames', 'No black or empty frames', `0 black segments ≥0.2 s, 0 uniform frames outside ${allowed.length} intentional flash/fade window(s)`, {
          intentional: allowed.map(([s, e]) => [Number(s.toFixed(2)), Number(e.toFixed(2))]),
          darkestFrameYavg: Math.min(...stats.map((s) => s.yavg)),
        }),
      );
  }

  // 7. loudness of the delivered file
  if (silent) results.push(notApplicable('loudness', 'Loudness (EBU R128, target −14 LUFS)'));
  else {
    const L = await measureLoudness(q.finalFile);
    const dI = Math.abs(L.integrated - MIX.targetLufs);
    const status: CheckStatus = dI <= 1.5 && L.truePeak <= -0.5 ? 'pass' : dI <= 3 && L.truePeak <= 0 ? 'warn' : 'fail';
    results.push({ id: 'loudness', title: 'Loudness (EBU R128, target −14 LUFS)', status, detail: `${L.integrated} LUFS integrated, peak ${L.truePeak} dBFS`, data: L });
  }

  // 8. sound events anchored to the picture (structural sync); a film without sound has none to anchor, and an empty
  //    cue sheet would pass this check without checking anything
  if (silent) results.push(notApplicable('av-structural', 'Sound events anchored to shots'));
  else {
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
  if (silent) results.push(notApplicable('av-measured', 'Measured A/V sync'));
  else {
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

  // 9b. captions follow the voice: every placed narration line is captioned from its first to its last word
  if (silent) results.push(notApplicable('caption-sync', 'Captions in sync with the narration'));
  else {
    const issues = captionSyncIssues(
      q.cueSheet.lines.filter((l) => l.tier !== 'placeholder'),
      q.layout.filter((b) => b.kind === 'caption'),
    );
    results.push(
      issues.length
        ? fail('caption-sync', 'Captions in sync with the narration', issues.join('; '))
        : ok('caption-sync', 'Captions in sync with the narration', `${q.cueSheet.lines.length} narration lines captioned within ±0.12 s`),
    );
  }

  // 10. text inside platform safe area, captions never overlapping each other
  {
    const out = q.layout.filter((b) => b.x < safeArea.left - 0.5 || b.x + b.w > safeArea.right + 0.5 || b.y < safeArea.top - 0.5 || b.y + b.h > safeArea.bottom + 0.5);
    const caps = q.layout.filter((b) => b.kind === 'caption').sort((x, y) => x.start - y.start);
    const overlaps = caps.filter((c, i) => i > 0 && c.start < caps[i - 1].end - 1e-3);
    results.push(
      out.length || overlaps.length
        ? fail(
            'safe-area',
            'Captions and graphics inside safe area',
            `${out.length} box(es) outside: ${out.map((b) => `${b.kind} "${b.text}" [${b.x.toFixed(0)},${b.y.toFixed(0)},${b.w.toFixed(0)}x${b.h.toFixed(0)}]`).join('; ')}; ${overlaps.length} caption overlap(s)`,
          )
        : ok(
            'safe-area',
            'Captions and graphics inside safe area',
            `${q.layout.length} text boxes inside [${safeArea.left},${safeArea.top}]–[${safeArea.right},${safeArea.bottom}]; ${caps.length} captions, no overlaps`,
          ),
    );
  }

  // 11. render / pipeline logs
  {
    const errors = q.logFiles.flatMap((f) => readLog(f)).filter((r) => r.level === 'error');
    results.push(
      errors.length
        ? fail(
            'logs',
            'No errors in render logs',
            `${errors.length} error record(s): ${errors
              .slice(0, 3)
              .map((e) => e.msg + ' ' + JSON.stringify(e.data ?? {}))
              .join(' | ')}`,
          )
        : ok('logs', 'No errors in render logs', `${q.logFiles.length} log file(s) scanned`),
    );
  }

  // 12. narration provenance — technical audio correctness is separate from production narration quality.
  //     scratch (Flite) / placeholder (silence) voices never count as finished narration: this check then
  //     WARNs and *blocks production readiness*, even if every other check passes.
  if (silent) results.push(notApplicable('narration', 'Narration source (voice tier)'));
  else {
    const lines = q.cueSheet.lines;
    const byTier = new Map<string, string[]>();
    for (const l of lines) byTier.set(l.tier, [...(byTier.get(l.tier) ?? []), l.lineId]);
    const summary = [...byTier.entries()].map(([t, ids]) => `${t}: ${ids.length}`).join(', ');
    const providers = [...new Set(lines.map((l) => `${l.provider}${l.note ? ` (${l.note})` : ''}`))];
    const nonProduction = lines.filter((l) => !PRODUCTION_TIERS.includes(l.tier));
    const data = { tiers: Object.fromEntries(byTier), providers };
    if (!lines.length) results.push(warn('narration', 'Narration source (voice tier)', 'film has no narration', data, true));
    else if (nonProduction.length)
      results.push(
        warn(
          'narration',
          'Narration source (voice tier)',
          `NOT PRODUCTION NARRATION — ${nonProduction.length}/${lines.length} line(s) use a ${[...new Set(nonProduction.map((l) => l.tier.toUpperCase()))].join('/')} voice (${summary}). ` +
            `Technically correct audio, but blocks production readiness: record voice/ takes or use the local neural voice (provider "kokoro").`,
          data,
          true,
        ),
      );
    else {
      const neural = lines.some((l) => l.tier === 'neural');
      results.push(ok('narration', 'Narration source (voice tier)', `${summary} — ${providers.join('; ')}${neural ? '. Synthetic (AI) voice: disclose it where the platform requires.' : ''}`, data));
    }
  }

  // 13. narration intelligibility & placement, measured on the delivered mix with local speech recognition.
  //     Each line is transcribed inside its own time window (with music/SFX/ambience present) and compared with
  //     the script → proves the right words are audible at the times the captions show them.
  if (silent) results.push(notApplicable('intelligibility', 'Narration intelligible in the mix (ASR)'));
  else {
    const lines = q.cueSheet.lines.filter((l) => l.tier !== 'placeholder');
    const { MODELS, modelCached, readAudio16k } = await import('../../integrations/models/index.js');
    if (!lines.length) results.push(warn('intelligibility', 'Narration intelligible in the mix (ASR)', 'no spoken narration to verify'));
    else if (!modelCached(MODELS.whisper) && offline())
      results.push(warn('intelligibility', 'Narration intelligible in the mix (ASR)', 'skipped: speech model not cached (npm run fae -- models fetch)', undefined, true));
    else {
      try {
        const { transcribeRange, wordErrorRate } = await import('../../integrations/models/index.js');
        const audio = await readAudio16k(q.finalFile);
        const per: Array<{ lineId: string; wer: number; heard: string }> = [];
        for (const l of lines) {
          const heard = await transcribeRange(audio, l.start - 0.06, l.end + 0.12);
          per.push({ lineId: l.lineId, wer: Number(wordErrorRate(l.spoken, heard).toFixed(3)), heard });
        }
        const overall = wordErrorRate(lines.map((l) => l.spoken).join(' '), per.map((p) => p.heard).join(' '));
        const worst = [...per].sort((a, b) => b.wer - a.wer)[0];
        const bad = per.filter((p) => p.wer > 0.4);
        const status: CheckStatus = overall <= 0.12 && !bad.length ? 'pass' : overall <= 0.3 ? 'warn' : 'fail';
        results.push({
          id: 'intelligibility',
          title: 'Narration intelligible in the mix (ASR)',
          status,
          detail:
            `word error rate ${(overall * 100).toFixed(1)}% over ${lines.length} lines (Whisper base.en on the final mix); worst ${worst.lineId} ${(worst.wer * 100).toFixed(0)}%` +
            (bad.length ? `; unclear: ${bad.map((b) => `${b.lineId} heard "${b.heard}"`).join('; ')}` : ''),
          data: { overallWer: Number(overall.toFixed(3)), lines: per },
          blocksProduction: status !== 'pass',
        });
        // per-line structure: missing, truncated, duplicated or misassigned narration
        const verdicts = lines.map((l, i) =>
          classifyNarrationLine(
            { lineId: l.lineId, spoken: l.spoken },
            per[i].heard,
            lines.filter((o) => o.lineId !== l.lineId),
          ),
        );
        const structural = verdicts.filter((v) => v.verdict !== 'ok' && v.verdict !== 'unclear');
        results.push(
          structural.length
            ? fail(
                'narration-lines',
                'Every narration line present once, complete, at its place (ASR)',
                structural.map((v) => `${v.lineId} ${v.verdict.toUpperCase()}: ${v.detail ?? `heard "${v.heard}"`}`).join('; '),
              )
            : ok('narration-lines', 'Every narration line present once, complete, at its place (ASR)', `${verdicts.length} lines: none missing, truncated, duplicated or misassigned`),
        );
        results[results.length - 1].data = { lines: verdicts };
      } catch (e) {
        results.push(warn('intelligibility', 'Narration intelligible in the mix (ASR)', `could not run speech recognition: ${(e as Error).message.slice(0, 200)}`, undefined, true));
      }
    }
  }

  // 13. exposure per shot (decoded final film; flashes and fades excluded), judged against the shot's lighting
  //     intent: a low-key shot may be dark while its subject reads; insert shots must not clip their detail
  if (fs.existsSync(q.finalFile)) {
    const KS = [0.25, 0.5, 0.75]; // the same fractions the renderer samples character framing at
    const plan = timeline.shots
      .flatMap((ts) => KS.map((k, ki) => ({ shot: ts.id, ki, frame: ts.startFrame + Math.min(ts.frames - 1, Math.round(ts.frames * k)) })))
      .filter((x) => !inAllowed(x.frame / fps));
    const imgs = await sampleLuma(
      q.finalFile,
      plan.map((x) => x.frame),
    );
    const byShot = new Map<string, { luma: LumaStats[]; subject: SubjectStats[]; centre: number[] }>();
    for (const x of plan) {
      const img = imgs.get(x.frame);
      if (!img) continue;
      const shot = spec.shots.find((s) => s.id === x.shot)!;
      const acc = byShot.get(x.shot) ?? { luma: [], subject: [], centre: [] };
      acc.luma.push(lumaStats(img));
      const views = q.shotStates?.[x.shot]?.framing?.[x.ki]?.views;
      const subj = views ? pickSubject(shot, views) : undefined;
      if (subj?.headNdc) acc.subject.push(subjectWindow(img, LUMA_W, LUMA_H, subj.headNdc, subj.height));
      if (shot.camera.size === 'insert') acc.centre.push(centreClipped(img, LUMA_W, LUMA_H));
      byShot.set(x.shot, acc);
    }
    const shots = timeline.shots.map((ts) => {
      const a = byShot.get(ts.id);
      const shot = spec.shots.find((s) => s.id === ts.id)!;
      return exposureVerdict(ts.id, a?.luma ?? [], { intent: shot.lighting.intent, subject: a?.subject, centreClipped: a?.centre.length ? a.centre : undefined });
    });
    const black = shots.filter((x) => x.verdict === 'black');
    const bad = shots.filter((x) => !EXPOSURE_ACCEPTED.has(x.verdict) && x.verdict !== 'black');
    const lowKey = shots.filter((x) => x.verdict === 'low-key');
    const fmt = (xs: typeof shots) =>
      xs
        .map((x) => {
          const extra = [
            x.subject ? `subject contrast ${x.subject.contrast}, highlight ${x.subject.highlight}${x.subject.readable ? ' — reads' : ' — does not read'}` : '',
            x.centreClipped !== undefined ? `centre clipped ${(x.centreClipped * 100).toFixed(1)}%` : '',
            x.verdict === 'dark' && x.subject?.readable ? 'set lighting.intent "low-key" if the darkness is intended' : '',
          ].filter(Boolean);
          return `${x.shot} ${x.verdict} (mean ${x.mean}, contrast ${x.contrast}, crushed ${(x.crushed * 100).toFixed(0)}%, clipped ${(x.blown * 100).toFixed(1)}%${extra.length ? '; ' + extra.join('; ') : ''})`;
        })
        .join('; ');
    const note = lowKey.length ? ` · low-key by intent, subject reads: ${lowKey.map((x) => x.shot).join(', ')}` : '';
    if (black.length) results.push({ ...fail('exposure', 'Exposure per shot', `effectively black: ${fmt(black)}${bad.length ? `; also ${fmt(bad)}` : ''}`), data: { shots } });
    else if (bad.length) results.push(warn('exposure', 'Exposure per shot', fmt(bad) + note, { shots }));
    else results.push(ok('exposure', 'Exposure per shot', `${shots.length} shots within exposure limits (darkest mean ${Math.min(...shots.map((x) => x.mean))})${note}`, { shots }));
  }

  // frames that drew differently when they were rendered again (only when there are any)
  const drew = determinismCheck(q.shotStates ?? {});
  if (drew) results.push(drew);

  // 14. scene integrity (runtime diagnostics recorded at render time)
  if (q.shotStates) {
    const issues: string[] = [];
    let known = 0;
    for (const ts of timeline.shots) {
      const sc = q.shotStates[ts.id]?.scene;
      if (!sc) continue;
      known++;
      if (sc.meshes === 0) issues.push(`${ts.id}: empty scene`);
      if (sc.unknownTracks.length) issues.push(`${ts.id}: tracks drive unknown controls ${sc.unknownTracks.join(', ')}`);
      if (sc.runtimeErrors.length) issues.push(`${ts.id}: runtime errors ${sc.runtimeErrors.slice(0, 2).join(' | ')}`);
    }
    if (issues.length) results.push(fail('scene', 'Scene integrity (sets, props, animated controls)', issues.join('; ')));
    else if (known < timeline.shots.length)
      results.push(warn('scene', 'Scene integrity (sets, props, animated controls)', `diagnostics for ${known}/${timeline.shots.length} shots (the others were rendered by an older engine version)`));
    else results.push(ok('scene', 'Scene integrity (sets, props, animated controls)', `${known} shots: every track drives a known control, no runtime errors`));

    // 15. character framing
    const samples = Object.fromEntries(Object.entries(q.shotStates).map(([k, v]) => [k, v.framing]));
    const withSamples = spec.shots.filter((x) => x.characters.length && samples[x.id]?.length).length;
    const needed = spec.shots.filter((x) => x.characters.length).length;
    const fi = framingIssues(spec, samples);
    const detail = fi.map((i) => `${i.shot}: ${i.detail}`).join('; ');
    if (fi.some((i) => i.blocking)) results.push(warn('framing', 'Character framing (faces visible where the shot needs them)', detail, { issues: fi }, true));
    else if (fi.length) results.push(warn('framing', 'Character framing (faces visible where the shot needs them)', detail, { issues: fi }));
    else if (withSamples < needed)
      results.push(
        warn('framing', 'Character framing (faces visible where the shot needs them)', `framing samples for ${withSamples}/${needed} shots with characters (re-render the others to inspect them)`),
      );
    else results.push(ok('framing', 'Character framing (faces visible where the shot needs them)', `${needed} shots with characters: subjects in frame, faces visible in close and reaction shots`));
  }

  // 16. story critique (the same critique `fae validate` prints)
  if (q.critique) {
    const errs = q.critique.issues.filter((i) => i.severity === 'error');
    const warns = q.critique.issues.filter((i) => i.severity !== 'error');
    const data = { score: q.critique.score, tension: q.critique.tension, issues: q.critique.issues };
    if (errs.length) results.push(fail('story', 'Story critique (causality, tension, ending)', `${errs.length} error(s): ${errs.map((i) => i.message).join('; ')}`, data));
    else if (warns.length)
      results.push(warn('story', 'Story critique (causality, tension, ending)', `score ${q.critique.score}/100; ${warns.map((i) => `${i.shot ? i.shot + ': ' : ''}${i.message}`).join('; ')}`, data));
    else results.push(ok('story', 'Story critique (causality, tension, ending)', `score ${q.critique.score}/100, no issues`, data));
  }

  // 17. dead air in the mix
  if (silent) results.push(notApplicable('audio-dead-air', 'No unintended silence in the mix'));
  else if (fs.existsSync(q.finalFile)) {
    const runs = deadAir(await audioEnvelope(q.finalFile, fps), spec, timeline);
    results.push(
      runs.length
        ? warn('audio-dead-air', 'No unintended silence in the mix', `silent stretches (s): ${runs.map(([a, b]) => `${a}–${b}`).join(', ')}`, { runs }, true)
        : ok('audio-dead-air', 'No unintended silence in the mix', 'ambience/music continuous outside the climax silence'),
    );
  }
  return results;
}

/**
 * Production readiness is separate from technical QC: a film is "ready for review" only when nothing FAILs and
 * no blocking WARN remains. Even then it is *not* approved — a human runs `approve <id> film`.
 */
export function productionBlockers(results: CheckResult[]): string[] {
  return results.filter((r) => r.status === 'fail' || (r.status === 'warn' && r.blocksProduction)).map((r) => `${r.status.toUpperCase()} ${r.title}`);
}

export function overallStatus(results: CheckResult[]): CheckStatus {
  if (results.some((r) => r.status === 'fail')) return 'fail';
  if (results.some((r) => r.status === 'warn')) return 'warn';
  return 'pass';
}
