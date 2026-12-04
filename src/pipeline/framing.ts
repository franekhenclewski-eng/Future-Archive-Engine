/**
 * Framing preflight: load each shot in the render runtime at draft quality and ask FAE.inspect where every
 * character lands at a few sample times — without rendering or encoding a single frame. Catches characters
 * placed out of frame, hidden faces and missing participants seconds before a render that would take minutes.
 * The same analysis (framingIssues) runs again in QC on samples taken from the real render.
 */
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import type { Logger } from '../core/logger.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { framingIssues, type CharacterViewSample, type FramingIssue } from '../engines/qc/index.js';

export interface FramingReport {
  samples: Record<string, CharacterViewSample[]>;
  issues: FramingIssue[];
  seconds: number;
}

/** Sample frames spread over a shot's editorial frames (not the transition handle). */
export function sampleFrames(frames: number, n = 5): number[] {
  if (frames <= 1) return [0];
  return [...new Set(Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * (frames - 1))))];
}

export async function framingPreflight(spec: ProductionSpec, opts: { shots?: string[]; log?: Logger; session?: RuntimeSession } = {}): Promise<FramingReport> {
  const t0 = Date.now();
  await ensureRuntimeBuilt(opts.log);
  const tl = buildTimeline(spec);
  const quality = QUALITY.draft;
  const session = opts.session ?? (await RuntimeSession.open(quality, opts.log));
  const samples: Record<string, CharacterViewSample[]> = {};
  try {
    for (const shot of spec.shots) {
      if (opts.shots && !opts.shots.includes(shot.id)) continue;
      if (!shot.characters.length) continue;
      await session.load(buildPayload(spec, shot, quality));
      const ts = tl.shots.find((s) => s.id === shot.id)!;
      samples[shot.id] = [];
      for (const f of sampleFrames(ts.frames)) samples[shot.id].push({ frame: f, views: await session.inspect(f) });
    }
  } finally {
    if (!opts.session) await session.close();
  }
  const issues = framingIssues(spec, samples);
  for (const i of issues) (i.blocking ? opts.log?.error : opts.log?.warn)?.call(opts.log, `framing ${i.kind}: ${i.detail}`, { shot: i.shot });
  return { samples, issues, seconds: (Date.now() - t0) / 1000 };
}
