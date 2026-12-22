/**
 * Foot contact of a shot measured in the browser runtime (design §2.8): every frame of the drawn characters sampled by
 * FAE.feet v2, a fresh reload of the shot re-sampled on every 12th frame plus the first and the last, sub-frame
 * re-sampling of discontinuity candidates (bisection, batched in rounds), and the six owner metrics of
 * character/contact-metrics.ts.
 *
 * The windows a foot must hold come from the plan (`contactSchedule`), never from the body being measured. A production
 * pinned to legacy 1.0.0 has no plan: its windows are the model-1 clip windows the legacy controller publishes per frame
 * (a planted foot is flat on heel and ball), and it has no leg IK, so its IK error is not applicable.
 */
import { contactSchedule, floorSampler, measureContact, summarizeContact, type ContactReport, type FootContactSample, type FootContactSummary } from '../../character/index.js';
import type { RuntimeShot } from '../runtime/context.js';

type ContactSchedule = ReturnType<typeof contactSchedule>;
type ContactWindow = ContactSchedule['windows'][number];

/** What the measurement needs from a runtime session (RuntimeSession; tests pass a fake). */
export interface FeetSource {
  load(payload: RuntimeShot): Promise<unknown>;
  feet(frames: number[]): Promise<Record<string, FootContactSample[]>>;
}

/** Every `n`-th frame plus the first and the last: the frames re-sampled after a fresh reload. */
export function freshFrames(total: number, n = 12): number[] {
  const out = new Set<number>([0, total - 1]);
  for (let f = 0; f < total; f += n) out.add(f);
  return [...out].filter((f) => f >= 0 && f < total).sort((a, b) => a - b);
}

/** Windows of the legacy controller read from its published contact (consecutive frames with the same contact). */
export function scheduleFromSamples(cast: string, samples: FootContactSample[], fps: number): ContactSchedule {
  const windows: ContactWindow[] = [];
  const frames = samples.filter((s) => s.cast === cast).sort((a, b) => a.frame - b.frame);
  for (const side of ['L', 'R'] as const) {
    let open: { t0: number; t1: number } | null = null;
    for (const s of frames) {
      const planted = s.feet[side].plan.contact.length > 0;
      if (planted && open && Math.abs(s.t - open.t1 - 1 / fps) < 1e-6) open.t1 = s.t;
      else {
        if (open) windows.push({ side, t0: open.t0, t1: open.t1, stance: null, kind: 'FF-HO', active: ['heel', 'ball'], footprint: null });
        open = planted ? { t0: s.t, t1: s.t } : null;
      }
    }
    if (open) windows.push({ side, t0: open.t0, t1: open.t1, stance: null, kind: 'FF-HO', active: ['heel', 'ball'], footprint: null });
  }
  return { cast, version: '1.0.0', windows };
}

/**
 * The measurement, with its synchronous re-sampling (discontinuity bisection) served from a cache the session fills in
 * rounds. The cache starts with the frame samples (the controller is a pure function of t, and the fresh samples check
 * that). In a round, a bisection that asks for a time not fetched yet records that time and goes on with a stand-in
 * value; every later time it asks depends on the stand-in, so it records no more. The recorded times (one per open
 * bisection) are drawn in one session call and the measurement runs again; a round with nothing recorded is exact.
 * Each round settles at least one bisection step of every open candidate, so the rounds are about the bisection depth.
 */
async function measureWithResample(src: FeetSource, input: Omit<Parameters<typeof measureContact>[0], 'resample'>, fps: number): Promise<ContactReport> {
  const cache = new Map<number, FootContactSample[]>();
  for (const s of input.samples) {
    const at = cache.get(s.t);
    if (at) at.push(s);
    else cache.set(s.t, [s]);
  }
  for (let round = 0; round < 1000; round++) {
    const pending: number[] = [];
    let last: FootContactSample[] = input.samples;
    let guessing = false;
    const report = measureContact({
      ...input,
      resample: (t) => {
        const hit = cache.get(t);
        if (hit) {
          // a bisection starts on two frame times; a time between frames continues the current one
          if (Number.isInteger(Math.round(t * fps * 1e6) / 1e6)) guessing = false;
          if (!guessing) last = hit;
          return hit;
        }
        if (!guessing) pending.push(t);
        guessing = true;
        return last;
      },
    });
    if (!pending.length) return report;
    const times = [...new Set(pending)];
    const frames = times.map((t) => t * fps);
    const got = Object.values(await src.feet(frames)).flat();
    times.forEach((t, i) =>
      cache.set(
        t,
        got.filter((s) => s.frame === frames[i]),
      ),
    );
  }
  throw new Error('foot contact: the discontinuity bisection did not converge');
}

export interface ShotFootContact {
  report: ContactReport;
  samples: number;
  freshFrames: number;
  subFrames: number;
}

/**
 * Measure the foot contact of `payload`'s characters (the shot must be loaded in `src`; it is reloaded once for the
 * fresh samples). `frames`: the number of frames the shot renders.
 */
export async function measureShotFeet(src: FeetSource, payload: RuntimeShot, frames: number): Promise<ShotFootContact> {
  const fps = payload.fps;
  const all = Array.from({ length: frames }, (_, f) => f);
  const samples = Object.values(await src.feet(all)).flat();
  // fresh: a reloaded page, the frames evaluated from the last to the first (any hidden state would show)
  await src.load(payload);
  const fresh = Object.values(await src.feet(freshFrames(frames).reverse())).flat();
  const loco = payload.locomotion;
  const casts = [...new Set(samples.map((s) => s.cast))];
  const schedules: Record<string, ContactSchedule> = {};
  for (const cast of casts) {
    const plan = loco.mode === 'plan' ? loco.plans[cast] : undefined;
    schedules[cast] = plan ? contactSchedule(plan) : scheduleFromSamples(cast, samples, fps);
  }
  const floor = floorSampler(payload.shot.environment.template);
  let subFrames = 0;
  const counting: FeetSource = {
    load: (p) => src.load(p),
    feet: (f) => {
      subFrames += f.length;
      return src.feet(f);
    },
  };
  const report = await measureWithResample(counting, { samples, fresh, schedules, floor: (x, z) => floor(x, z).y ?? 0, fps }, fps);
  return { report, samples: samples.length, freshFrames: fresh.length, subFrames };
}

/** The record a shot keeps (ShotState.footContact), the full report being the file `report`. */
export function footContactSummary(payload: RuntimeShot, report: ContactReport, reportFile: string): FootContactSummary {
  return summarizeContact(report, { backend: 'threejs', locomotion: payload.locomotion.version, report: reportFile });
}
