/**
 * Timeline — the ONLY place where absolute film time is derived.
 *
 * Editorial model ("handles"): shot i occupies [start_i, start_i + duration_i).
 * A non-cut transition of length d out of shot i is rendered as a tail handle:
 * shot i is rendered d seconds longer and the transition is played over the
 * first d seconds of shot i+1. Film length therefore always equals the sum of
 * shot durations and narration/audio positions never drift because of
 * transitions.
 */
import type { ProductionSpec, ShotSpec } from './schema.js';

export interface TimelineShot {
  id: string;
  index: number;
  start: number; // absolute seconds
  duration: number; // editorial duration
  end: number;
  handle: number; // extra seconds rendered after `end` for the outgoing transition
  frames: number; // editorial frames
  renderFrames: number; // frames actually rendered (editorial + handle)
  startFrame: number;
  transitionOut: ShotSpec['transitionOut'];
}

export interface Timeline {
  fps: number;
  duration: number;
  totalFrames: number;
  shots: TimelineShot[];
}

/** Round seconds to a whole number of frames. */
export function toFrames(seconds: number, fps: number): number {
  return Math.round(seconds * fps);
}

export function buildTimeline(spec: Pick<ProductionSpec, 'shots' | 'format'>): Timeline {
  const fps = spec.format.fps;
  let frameCursor = 0;
  const shots: TimelineShot[] = spec.shots.map((shot, index) => {
    const frames = toFrames(shot.duration, fps);
    const isLast = index === spec.shots.length - 1;
    const t = shot.transitionOut;
    const handle = !isLast && t.type !== 'cut' ? toFrames(t.duration, fps) / fps : 0;
    const startFrame = frameCursor;
    frameCursor += frames;
    return {
      id: shot.id,
      index,
      start: startFrame / fps,
      duration: frames / fps,
      end: (startFrame + frames) / fps,
      handle,
      frames,
      renderFrames: frames + toFrames(handle, fps),
      startFrame,
      transitionOut: t,
    };
  });
  return { fps, duration: frameCursor / fps, totalFrames: frameCursor, shots };
}

/**
 * The end of shot `index` on its own clock, in spec seconds: its duration plus the tail handle of its transition. Unlike
 * `renderFrames` it is not rounded to frames, so it is the same at every fps.
 */
export function shotEndSeconds(spec: Pick<ProductionSpec, 'shots'>, index: number): number {
  const { duration, transitionOut: t } = spec.shots[index];
  return duration + (index < spec.shots.length - 1 && t.type !== 'cut' ? t.duration : 0);
}

export function shotAt(timeline: Timeline, time: number): TimelineShot | undefined {
  return timeline.shots.find((s) => time >= s.start && time < s.end);
}
