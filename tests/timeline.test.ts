import { describe, expect, it } from 'vitest';
import { buildTimeline, shotAt, toFrames } from '../src/core/timeline.js';
import { clone, loadArchive001 } from './helpers.js';

describe('timeline', () => {
  const spec = loadArchive001();
  const tl = buildTimeline(spec);

  it('film length equals the sum of shot durations (transitions are handles, not overlaps)', () => {
    const sum = spec.shots.reduce((a, s) => a + s.duration, 0);
    expect(tl.duration).toBeCloseTo(sum, 6);
    expect(tl.totalFrames).toBe(toFrames(sum, 30));
  });

  it('shots are contiguous and frame-aligned', () => {
    tl.shots.forEach((s, i) => {
      if (i > 0) expect(s.start).toBeCloseTo(tl.shots[i - 1].end, 6);
      expect(s.startFrame).toBe(Math.round(s.start * 30));
    });
    expect(tl.shots.reduce((a, s) => a + s.frames, 0)).toBe(tl.totalFrames);
  });

  it('non-cut transitions add a tail handle to the outgoing shot only', () => {
    tl.shots.forEach((s, i) => {
      const t = spec.shots[i].transitionOut;
      const last = i === tl.shots.length - 1;
      if (t.type === 'cut' || last) expect(s.handle).toBe(0);
      else expect(s.handle).toBeCloseTo(t.duration, 6);
      expect(s.renderFrames).toBe(s.frames + toFrames(s.handle, 30));
    });
  });

  it('shotAt finds the shot under a time', () => {
    expect(shotAt(tl, 0)?.id).toBe('S01');
    expect(shotAt(tl, tl.shots[4].start + 0.01)?.id).toBe('S05');
  });

  it('ignores the transition on the last shot', () => {
    const s = clone(spec);
    s.shots[s.shots.length - 1].transitionOut = { type: 'dissolve', duration: 0.5 };
    const t = buildTimeline(s);
    expect(t.shots[t.shots.length - 1].handle).toBe(0);
  });
});
