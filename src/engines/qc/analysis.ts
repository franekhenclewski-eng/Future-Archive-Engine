/**
 * Pure analysis behind the image, framing, scene, story and audio-continuity QC checks (unit-tested; the
 * ffmpeg/runtime plumbing lives in checks.ts and the pipeline).
 */
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import { imageQc, deadAirQc, lightingQc } from '../../core/style.js';
import { normaliseWords, wordErrorRate } from '../../integrations/models/index.js';

export interface LumaStats {
  mean: number;
  p5: number;
  p95: number;
  p99: number;
  crushed: number;
  blown: number;
}

/** Statistics of one 8-bit luma image. */
export function lumaStats(px: Uint8Array): LumaStats {
  const hist = new Uint32Array(256);
  let sum = 0;
  for (const v of px) {
    hist[v]++;
    sum += v;
  }
  const n = px.length || 1;
  const pct = (q: number) => {
    let acc = 0;
    for (let i = 0; i < 256; i++) if ((acc += hist[i]) >= q * n) return i;
    return 255;
  };
  let crushed = 0;
  let blown = 0;
  for (let i = 0; i <= imageQc.crushedLuma; i++) crushed += hist[i];
  for (let i = imageQc.blownLuma; i < 256; i++) blown += hist[i];
  return { mean: sum / n, p5: pct(0.05), p95: pct(0.95), p99: pct(0.99), crushed: crushed / n, blown: blown / n };
}

export type LightingIntent = 'normal' | 'low-key' | 'high-key';

/** Readability of the subject region in one frame. */
export interface SubjectStats {
  /** highlight − p5 */
  contrast: number;
  /** 98th percentile: a rim or key light covers only a few percent of the window */
  highlight: number;
  mean: number;
}

const pctOf = (vals: number[], q: number) => {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/**
 * Luma statistics of the subject window: head and upper body of a character whose head projects to `headNdc`
 * (x right, y up, ±1) and who is `height` of the frame height tall. The window is about one body-height wide so a
 * silhouette is measured against what is behind it.
 */
export function subjectWindow(px: Uint8Array, w: number, h: number, headNdc: [number, number], height: number): SubjectStats {
  const cx = ((headNdc[0] + 1) / 2) * w;
  const cy = ((1 - headNdc[1]) / 2) * h;
  const bodyPx = Math.max(0.08, Math.min(1, height)) * h;
  const halfW = Math.max(6, bodyPx * 0.5);
  const x0 = Math.max(0, Math.floor(cx - halfW));
  const x1 = Math.min(w, Math.ceil(cx + halfW));
  const y0 = Math.max(0, Math.floor(cy - Math.max(4, bodyPx * 0.15)));
  const y1 = Math.min(h, Math.ceil(cy + Math.max(8, bodyPx * 0.55)));
  const vals: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals.push(px[y * w + x]);
  if (!vals.length) return { contrast: 0, highlight: 0, mean: 0 };
  const hi = pctOf(vals, 0.98);
  return { contrast: hi - pctOf(vals, 0.05), highlight: hi, mean: vals.reduce((a, v) => a + v, 0) / vals.length };
}

/** Share of the centre area (lightingQc.insertCentre of width and height) at or above lightingQc.insertClipLuma. */
export function centreClipped(px: Uint8Array, w: number, h: number): number {
  const f = lightingQc.insertCentre;
  const x0 = Math.floor((w * (1 - f)) / 2);
  const x1 = Math.ceil((w * (1 + f)) / 2);
  const y0 = Math.floor((h * (1 - f)) / 2);
  const y1 = Math.ceil((h * (1 + f)) / 2);
  let n = 0;
  let c = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      n++;
      if (px[y * w + x] >= lightingQc.insertClipLuma) c++;
    }
  return n ? c / n : 0;
}

export interface ShotExposure {
  shot: string;
  samples: number;
  mean: number;
  contrast: number;
  crushed: number;
  blown: number;
  p99: number;
  intent: LightingIntent;
  /** average subject-window contrast and p95 (when a character was in frame) */
  subject?: { contrast: number; highlight: number; readable: boolean };
  /** insert shots: share of the centre area clipped */
  centreClipped?: number;
  /**
   * ok · low-key (dark by intent, subject reads: accepted) · black (nothing visible: FAIL) · dark (underexposed) ·
   * unreadable (low-key, but the subject does not read) · crushed · blown · clipped (document/screen detail lost) · flat
   */
  verdict: 'ok' | 'low-key' | 'black' | 'dark' | 'unreadable' | 'crushed' | 'blown' | 'clipped' | 'flat';
}

export interface ExposureContext {
  intent?: LightingIntent;
  /** subject-window stats of the samples that had a visible subject */
  subject?: SubjectStats[];
  /** centre clipping per sample (insert shots only) */
  centreClipped?: number[];
}

/** Combine a shot's samples (already filtered for intentional flashes/fades) into one verdict. */
export function exposureVerdict(shot: string, samples: LumaStats[], ctx: ExposureContext = {}): ShotExposure {
  const avg = <T>(xs: T[], f: (s: T) => number) => xs.reduce((a, s) => a + f(s), 0) / Math.max(1, xs.length);
  const mean = avg(samples, (s) => s.mean);
  const p99 = avg(samples, (s) => s.p99);
  const contrast = avg(samples, (s) => s.p95 - s.p5);
  const crushed = avg(samples, (s) => s.crushed);
  const blown = avg(samples, (s) => s.blown);
  const intent = ctx.intent ?? 'normal';
  const r = (x: number, d = 1) => Number(x.toFixed(d));
  let subject: ShotExposure['subject'];
  if (ctx.subject?.length) {
    const c = avg(ctx.subject, (s) => s.contrast);
    const p = avg(ctx.subject, (s) => s.highlight);
    subject = { contrast: r(c), highlight: r(p), readable: c >= lightingQc.subjectMinContrast && p >= lightingQc.subjectMinHighlight };
  }
  const clip = ctx.centreClipped?.length ? avg(ctx.centreClipped, (x) => x) : undefined;
  // without a character, a low-key frame reads when it has a practical/highlight or real contrast
  const reads = subject ? subject.readable : p99 >= imageQc.darkP99Luma || contrast >= imageQc.minContrast;
  const maxBlown = intent === 'high-key' ? lightingQc.highKeyMaxBlown : imageQc.maxBlown;
  let verdict: ShotExposure['verdict'] = 'ok';
  if (!samples.length) verdict = 'ok';
  else if (mean < imageQc.failMeanLuma && p99 < imageQc.failP99Luma) verdict = 'black';
  else if (blown > maxBlown) verdict = 'blown';
  else if (clip !== undefined && clip > lightingQc.insertMaxClipped) verdict = 'clipped';
  else {
    const dark = mean < imageQc.minMeanLuma && p99 < imageQc.darkP99Luma;
    const crush = crushed > imageQc.maxCrushed;
    if (dark || crush) verdict = intent === 'low-key' ? (reads ? 'low-key' : 'unreadable') : dark ? 'dark' : 'crushed';
    else if (contrast < imageQc.minContrast && intent !== 'low-key') verdict = 'flat';
  }
  return {
    shot,
    samples: samples.length,
    mean: r(mean),
    contrast: r(contrast),
    crushed: r(crushed, 3),
    blown: r(blown, 3),
    verdict,
    p99: r(p99),
    intent,
    ...(subject ? { subject } : {}),
    ...(clip !== undefined ? { centreClipped: r(clip, 3) } : {}),
  };
}

/**
 * The character whose readability decides a shot's exposure: the most prominent (tallest on screen) one with a
 * visible, unoccluded head whose framing intent is not offscreen. Undefined when no such character is in frame.
 */
export function pickSubject(shot: ProductionSpec['shots'][number], views: CharacterViewSample['views']) {
  const intent = new Map(shot.characters.map((c) => [c.cast, c.framing ?? 'required']));
  return views.filter((v) => v.head && !v.headOccluded && v.headNdc && intent.get(v.cast) !== 'offscreen').sort((a, b) => b.height - a.height)[0];
}

/** Accepted exposure verdicts (no warning). */
export const EXPOSURE_ACCEPTED: ReadonlySet<ShotExposure['verdict']> = new Set(['ok', 'low-key']);

export interface CharacterViewSample {
  frame: number;
  views: Array<{ cast: string; head: boolean; chest: boolean; feet: boolean; headOccluded: boolean; height: number; headNdc?: [number, number] }>;
}

export interface FramingIssue {
  shot: string;
  kind: 'subject-not-visible' | 'character-off-frame' | 'character-rarely-visible' | 'offscreen-visible' | 'face-hidden';
  blocking: boolean;
  detail: string;
}

const FACE_SIZES = new Set(['close', 'extreme-close', 'medium-close']);

/**
 * Framing problems from the runtime's samples:
 *  - a close/reaction shot whose subject's face is never visible (blocking — the shot fails its purpose);
 *  - a character placed in a shot who never appears in frame (warning — wasted or mis-blocked);
 *  - a character in frame whose head is always hidden behind set dressing (warning).
 */
export function framingIssues(spec: ProductionSpec, samples: Record<string, CharacterViewSample[] | undefined>): FramingIssue[] {
  const out: FramingIssue[] = [];
  for (const shot of spec.shots) {
    const s = samples[shot.id];
    if (!s?.length || !shot.characters.length) continue;
    const faceShot = shot.story?.intent === 'reaction' || (FACE_SIZES.has(shot.camera.size) && shot.story?.intent !== 'operate' && shot.story?.intent !== 'escalate');
    const faceSeen = s.some((x) => x.views.some((v) => v.head && !v.headOccluded));
    if (faceShot && !faceSeen)
      out.push({
        shot: shot.id,
        kind: 'subject-not-visible',
        blocking: true,
        detail: `${shot.camera.size} ${shot.story?.intent ?? ''} shot: no character's face visible in any sample`.replace('  ', ' '),
      });
    for (const c of shot.characters) {
      const vs = s.map((x) => x.views.find((v) => v.cast === c.cast)).filter((v): v is NonNullable<typeof v> => !!v);
      if (!vs.length) continue;
      const seen = vs.filter((v) => v.head || v.chest).length / vs.length;
      const intent = c.framing ?? 'required';
      if (intent === 'offscreen') {
        if (seen > 0.5) out.push({ shot: shot.id, kind: 'offscreen-visible', blocking: false, detail: `${c.cast} is marked offscreen but is in frame in ${Math.round(seen * 100)}% of samples` });
        continue;
      }
      if (vs.every((v) => !v.head && !v.chest && !v.feet)) {
        if (intent === 'required')
          out.push({ shot: shot.id, kind: 'character-off-frame', blocking: true, detail: `${c.cast} never in frame (required — move the character or the camera, or mark it "optional"/"offscreen")` });
        continue;
      }
      if (intent === 'required' && seen < 0.25)
        out.push({ shot: shot.id, kind: 'character-rarely-visible', blocking: false, detail: `${c.cast} in frame in only ${Math.round(seen * 100)}% of samples` });
      else if (vs.filter((v) => v.head).length >= 2 && vs.filter((v) => v.head).every((v) => v.headOccluded))
        out.push({ shot: shot.id, kind: 'face-hidden', blocking: false, detail: `${c.cast}: head in frame but always behind an object` });
    }
  }
  return out;
}

/**
 * Silent stretches in the delivered mix. Silence starting in the climax shot or the shot after it is the
 * intended "breath" after the music cut and is allowed; so are the first and last 0.3 s.
 */
export function deadAir(env: Array<{ t: number; rms: number }>, spec: ProductionSpec, timeline: Timeline): Array<[number, number]> {
  const climax = spec.shots.findIndex((s) => s.beat === 'climax');
  const allowFrom = climax >= 0 ? timeline.shots[climax].start : Infinity;
  const allowTo = climax >= 0 ? timeline.shots[Math.min(climax + 1, timeline.shots.length - 1)].end : -Infinity;
  const runs: Array<[number, number]> = [];
  let start: number | null = null;
  const dt = env.length > 1 ? env[1].t - env[0].t : 1 / 30;
  for (let i = 0; i <= env.length; i++) {
    const quiet = i < env.length && env[i].rms < deadAirQc.rmsDb;
    if (quiet && start === null) start = env[i].t;
    if (!quiet && start !== null) {
      const end = i < env.length ? env[i].t : env[env.length - 1].t + dt;
      if (end - start > deadAirQc.maxSeconds && !(start >= allowFrom && start < allowTo) && start > 0.3 && end < timeline.duration - 0.3) runs.push([Number(start.toFixed(2)), Number(end.toFixed(2))]);
      start = null;
    }
  }
  return runs;
}

// ---------------------------------------------------------------- narration line verification

export type LineVerdict = 'ok' | 'unclear' | 'missing' | 'truncated' | 'duplicated' | 'misassigned';

export interface LineCheck {
  lineId: string;
  verdict: LineVerdict;
  wer: number;
  heard: string;
  detail?: string;
}

const recall = (ref: string[], heard: string[]) => {
  if (!ref.length) return 1;
  const pool = new Map<string, number>();
  for (const w of heard) pool.set(w, (pool.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of ref) {
    const n = pool.get(w) ?? 0;
    if (n > 0) {
      hit++;
      pool.set(w, n - 1);
    }
  }
  return hit / ref.length;
};

/**
 * What a speech recognizer heard inside one narration line's window, judged against the script:
 *  - missing      nothing (or almost nothing) of the line is audible
 *  - misassigned  the audio matches another line of the script better than its own
 *  - duplicated   the line (or its start) is spoken twice
 *  - truncated    the beginning is there, the end is not
 *  - unclear      the words are there but the recognizer struggles (WER > 40 %)
 * Thresholds are deliberately tolerant: Whisper base.en mishears some words in a mix, so a verdict other than
 * ok/unclear needs a structural pattern, not just a high error rate.
 */
export function classifyNarrationLine(line: { lineId: string; spoken: string }, heard: string, others: Array<{ lineId: string; spoken: string }>): LineCheck {
  const ref = normaliseWords(line.spoken);
  const hyp = normaliseWords(heard);
  const wer = Number(wordErrorRate(line.spoken, heard).toFixed(3));
  const base = { lineId: line.lineId, wer, heard };
  const own = recall(ref, hyp);
  if (!hyp.length || (own < 0.2 && hyp.length < Math.max(2, ref.length * 0.3))) return { ...base, verdict: 'missing', detail: hyp.length ? `only "${heard}" audible` : 'silence in the line window' };
  const better = others.map((o) => ({ o, wer: wordErrorRate(o.spoken, heard) })).sort((a, b) => a.wer - b.wer)[0];
  if (better && better.wer <= 0.35 && better.wer + 0.3 < wer) return { ...base, verdict: 'misassigned', detail: `audio matches ${better.o.lineId} ("${better.o.spoken}")` };
  if (ref.length >= 3 && hyp.length >= ref.length * 1.5) {
    const head = ref.slice(0, 3).join(' ');
    const occurrences = hyp.join(' ').split(head).length - 1;
    if (occurrences >= 2 || recall([...ref, ...ref], hyp) >= 0.8) return { ...base, verdict: 'duplicated', detail: `heard ${hyp.length} words for a ${ref.length}-word line` };
  }
  if (ref.length >= 4) {
    const cut = Math.ceil(ref.length * 0.66);
    const headRecall = recall(ref.slice(0, cut), hyp);
    const tailRecall = recall(ref.slice(cut), hyp);
    if (headRecall >= 0.7 && tailRecall < 0.34) return { ...base, verdict: 'truncated', detail: `last words not heard: "${ref.slice(cut).join(' ')}"` };
  }
  if (wer > 0.4) return { ...base, verdict: 'unclear' };
  return { ...base, verdict: 'ok' };
}

/**
 * Captions follow the narration: every spoken line must be covered by caption events that start within
 * `tolerance` of the line's audio and do not end before it. Returns the problems found.
 */
export function captionSyncIssues(lines: Array<{ lineId: string; start: number; end: number }>, captions: Array<{ start: number; end: number }>, tolerance = 0.12): string[] {
  const issues: string[] = [];
  for (const l of lines) {
    const covering = captions.filter((c) => c.end > l.start + 1e-3 && c.start < l.end - 1e-3);
    if (!covering.length) {
      issues.push(`${l.lineId}: no caption while it is spoken (${l.start.toFixed(2)}–${l.end.toFixed(2)} s)`);
      continue;
    }
    const first = Math.min(...covering.map((c) => c.start));
    const last = Math.max(...covering.map((c) => c.end));
    if (Math.abs(first - l.start) > tolerance) issues.push(`${l.lineId}: caption starts ${(first - l.start).toFixed(2)} s from the voice`);
    if (last < l.end - tolerance) issues.push(`${l.lineId}: caption ends ${(l.end - last).toFixed(2)} s before the voice`);
  }
  return issues;
}
