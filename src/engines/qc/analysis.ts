/**
 * Pure analysis behind the image, framing, scene, story and audio-continuity QC checks (unit-tested; the
 * ffmpeg/runtime plumbing lives in checks.ts and the pipeline).
 */
import type { ProductionSpec } from '../../core/schema.js';
import type { Timeline } from '../../core/timeline.js';
import { imageQc, deadAirQc } from '../../core/style.js';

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

export interface ShotExposure {
  shot: string;
  samples: number;
  mean: number;
  contrast: number;
  crushed: number;
  blown: number;
  p99: number;
  verdict: 'ok' | 'black' | 'dark' | 'crushed' | 'blown' | 'flat';
}

/** Combine a shot's samples (already filtered for intentional flashes/fades) into one verdict. */
export function exposureVerdict(shot: string, samples: LumaStats[]): ShotExposure {
  const avg = (f: (s: LumaStats) => number) => samples.reduce((a, s) => a + f(s), 0) / Math.max(1, samples.length);
  const mean = avg((s) => s.mean);
  const p99 = avg((s) => s.p99);
  const contrast = avg((s) => s.p95 - s.p5);
  const crushed = avg((s) => s.crushed);
  const blown = avg((s) => s.blown);
  let verdict: ShotExposure['verdict'] = 'ok';
  if (!samples.length) verdict = 'ok';
  else if (mean < imageQc.failMeanLuma && p99 < imageQc.failP99Luma) verdict = 'black';
  else if (blown > imageQc.maxBlown) verdict = 'blown';
  else if (mean < imageQc.minMeanLuma && p99 < imageQc.darkP99Luma) verdict = 'dark';
  else if (crushed > imageQc.maxCrushed) verdict = 'crushed';
  else if (contrast < imageQc.minContrast) verdict = 'flat';
  const r = (x: number, d = 1) => Number(x.toFixed(d));
  return { shot, samples: samples.length, mean: r(mean), contrast: r(contrast), crushed: r(crushed, 3), blown: r(blown, 3), verdict, p99: r(p99) };
}

export interface CharacterViewSample {
  frame: number;
  views: Array<{ cast: string; head: boolean; chest: boolean; feet: boolean; headOccluded: boolean; height: number }>;
}

export interface FramingIssue {
  shot: string;
  kind: 'subject-not-visible' | 'character-off-frame' | 'face-hidden';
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
      if (vs.every((v) => !v.head && !v.chest && !v.feet)) out.push({ shot: shot.id, kind: 'character-off-frame', blocking: false, detail: `${c.cast} never in frame` });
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
