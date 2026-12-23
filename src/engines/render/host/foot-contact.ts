/**
 * Foot contact of a shot measured in the browser runtime (design §2.8): every frame of the drawn characters sampled by
 * FAE.feet v2, every 12th frame plus the first and the last sampled again on a newly loaded page, sub-frame re-sampling
 * of discontinuity candidates (bisection, batched in rounds), and the six owner metrics of character/contact-metrics.ts.
 *
 * What must be measured comes from the payload, not from what the page returns: every cast member of the shot, every
 * frame it renders, and a foot outside the set's floor table has no ground to be measured against. Whatever is missing
 * is listed in the report's `unmeasured` and fails.
 *
 * The windows a foot must hold come from the plan (`contactSchedule`), never from the body being measured. A production
 * pinned to legacy 1.0.0 has no plan: its windows are the model-1 clip windows the legacy controller publishes per frame
 * (a planted foot is flat on heel and ball), and it has no leg IK, so its IK error is not applicable.
 */
import { contactSchedule, floorSampler, measureContact, summarizeContact, type ContactReport, type FootContactSample, type FootContactSummary } from '../../character/index.js';
import type { RuntimeShot } from '../runtime/context.js';

/** How often the measurement of a shot is tried (the second time on a newly loaded page). */
export const FEET_ATTEMPTS = 2;

type ContactSchedule = ReturnType<typeof contactSchedule>;
type ContactWindow = ContactSchedule['windows'][number];

/** What the measurement needs from a runtime session (RuntimeSession; tests pass a fake). */
export interface FeetSource {
  /** load the page again (no module, cache or scene of the old one survives), then the shot */
  reload(payload: RuntimeShot): Promise<unknown>;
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
 * that). A bisection that asks for a time not fetched yet stops there (null: the metrics say it is not resolved); the
 * times all open bisections stopped at are drawn in one session call and the measurement runs again, until none is
 * open. A round takes every open bisection one step further, so there are about as many as one bisection has steps.
 */
async function measureWithResample(feet: FeetSource['feet'], input: Omit<Parameters<typeof measureContact>[0], 'resample'>, fps: number): Promise<ContactReport> {
  const cache = new Map<number, FootContactSample[]>();
  for (const s of input.samples) {
    const at = cache.get(s.t);
    if (at) at.push(s);
    else cache.set(s.t, [s]);
  }
  for (let round = 0; round < 100; round++) {
    const pending = new Set<number>();
    const report = measureContact({
      ...input,
      resample: (t) => {
        const hit = cache.get(t);
        if (!hit) pending.add(t);
        return hit ?? null;
      },
    });
    if (!pending.size) return report;
    const times = [...pending];
    const frames = times.map((t) => t * fps);
    const got = Object.values(await feet(frames)).flat();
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

/** One measurement; the shot must be loaded in `src`. */
async function measureOnce(src: FeetSource, payload: RuntimeShot, frames: number, signal?: AbortSignal): Promise<ShotFootContact> {
  const fps = payload.fps;
  const feet: FeetSource['feet'] = async (f) => {
    signal?.throwIfAborted();
    const r = await src.feet(f);
    signal?.throwIfAborted();
    return r;
  };
  const samples = Object.values(await feet(Array.from({ length: frames }, (_, f) => f))).flat();
  // fresh: a newly loaded page, the frames evaluated from the last to the first (any hidden state would show)
  await src.reload(payload);
  const fresh = Object.values(await feet(freshFrames(frames).reverse())).flat();
  const loco = payload.locomotion;
  // every cast member the shot draws, and any other the page returned
  const casts = new Set([...payload.shot.characters.map((c) => c.cast), ...samples.map((s) => s.cast)]);
  const schedules: Record<string, ContactSchedule> = {};
  for (const cast of casts) {
    if (loco.mode !== 'plan') schedules[cast] = scheduleFromSamples(cast, samples, fps);
    else if (loco.plans[cast]) schedules[cast] = contactSchedule(loco.plans[cast]);
    // a planned production without this character's plan: no window to hold, so the metrics report it as not measured
    else schedules[cast] = { cast, version: '2.0.0', windows: [] };
  }
  const floor = floorSampler(payload.shot.environment.template, payload.seed);
  let subFrames = 0;
  const counted: FeetSource['feet'] = (f) => {
    subFrames += f.length;
    return feet(f);
  };
  const report = await measureWithResample(counted, { samples, fresh, schedules, floor: (x, z) => floor(x, z).y, fps, frames }, fps);
  return { report, samples: samples.length, freshFrames: fresh.length, subFrames };
}

/**
 * Measure the foot contact of `payload`'s characters (the shot must be loaded in `src`; the page is loaded again for the
 * fresh samples). `frames`: the number of frames the shot renders. A measurement that throws (a page that crashed) is
 * tried once more on a newly loaded page; the second error, and an abort of `signal`, are the caller's.
 */
export async function measureShotFeet(src: FeetSource, payload: RuntimeShot, frames: number, o: { signal?: AbortSignal; onRetry?: (e: Error) => void } = {}): Promise<ShotFootContact> {
  for (let attempt = 1; ; attempt++) {
    o.signal?.throwIfAborted();
    try {
      if (attempt > 1) await src.reload(payload);
      return await measureOnce(src, payload, frames, o.signal);
    } catch (e) {
      o.signal?.throwIfAborted();
      if (attempt >= FEET_ATTEMPTS) throw e;
      o.onRetry?.(e instanceof Error ? e : new Error(String(e)));
    }
  }
}

/** The record a shot keeps (ShotState.footContact), the full report being the file `report`. */
export function footContactSummary(payload: RuntimeShot, report: ContactReport, reportFile: string): FootContactSummary {
  return summarizeContact(report, { backend: 'threejs', locomotion: payload.locomotion.version, report: reportFile });
}
