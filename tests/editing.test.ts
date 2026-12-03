import { describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/core/timeline.js';
import { buildSubtitles, chunkCaption } from '../src/engines/editing/subtitles.js';
import { buildVideoGraph } from '../src/engines/editing/compose.js';
import { safeArea, typography } from '../src/core/style.js';
import { textWidth } from '../src/engines/editing/text.js';
import type { PlacedLine } from '../src/engines/audio/narration.js';
import { clone, loadArchive001 } from './helpers.js';

const spec = loadArchive001();
const tl = buildTimeline(spec);
const lines: PlacedLine[] = spec.shots.flatMap((s, i) =>
  s.narration.map((n, k) => {
    const start = tl.shots[i].start + n.at;
    return {
      lineId: `${s.id}-${k}`,
      shotId: s.id,
      text: n.text,
      spoken: n.spoken ?? n.text,
      start,
      end: start + 2.2,
      windowEnd: tl.shots[i].end,
      tempo: 1,
      file: '',
      provider: 'test',
      tier: 'scratch' as const,
      production: false,
      note: '',
      pauses: [],
    };
  }),
);

describe('captions', () => {
  it('chunks never exceed two lines and every line fits the caption width', () => {
    for (const l of lines)
      for (const chunk of chunkCaption(l.text)) {
        expect(chunk.length).toBeLessThanOrEqual(2);
        for (const line of chunk) expect(textWidth(typography.caption.file, line, typography.caption.size)).toBeLessThanOrEqual(safeArea.right - safeArea.left);
      }
  });

  it('chunking preserves every word in order', () => {
    const text = 'It was on no inventory. No one had built it, and nobody could say where the power came from.';
    expect(chunkCaption(text).flat().join(' ').split(/\s+/)).toEqual(text.split(/\s+/));
  });

  it('all caption and graphic boxes sit inside the vertical safe area', () => {
    const { boxes } = buildSubtitles(spec, tl, lines);
    expect(boxes.length).toBeGreaterThan(lines.length);
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(safeArea.left);
      expect(b.x + b.w).toBeLessThanOrEqual(safeArea.right);
      expect(b.y).toBeGreaterThanOrEqual(safeArea.top);
      expect(b.y + b.h).toBeLessThanOrEqual(safeArea.bottom);
    }
  });

  it('captions do not overlap in time and stay inside the film', () => {
    const { boxes } = buildSubtitles(spec, tl, lines);
    const caps = boxes.filter((b) => b.kind === 'caption').sort((a, b) => a.start - b.start);
    for (let i = 1; i < caps.length; i++) expect(caps[i].start).toBeGreaterThanOrEqual(caps[i - 1].end - 1e-6);
    for (const c of caps) expect(c.end).toBeLessThanOrEqual(tl.duration + 1e-6);
  });

  it('ASS output declares the delivery resolution and uses bundled fonts', () => {
    const { ass, srt } = buildSubtitles(spec, tl, lines);
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toMatch(/Style: Caption,Inter SemiBold/);
    expect(srt.split('\n\n').filter(Boolean).length).toBeGreaterThan(0);
  });
});

describe('composition graph', () => {
  it('uses concat for cuts and xfade with cumulative offsets for dissolves', () => {
    const { graph } = buildVideoGraph(tl, { width: 1080, height: 1920 });
    const xfades = [...graph.matchAll(/xfade=transition=(\w+):duration=([\d.]+):offset=([\d.]+)/g)];
    const expected = tl.shots.filter((s, i) => i < tl.shots.length - 1 && s.handle > 0);
    expect(xfades).toHaveLength(expected.length);
    xfades.forEach((m, k) => {
      expect(Number(m[3])).toBeCloseTo(expected[k].end, 4); // transition starts where the outgoing shot's editorial cut would be
      expect(Number(m[2])).toBeCloseTo(expected[k].handle, 4);
    });
    expect((graph.match(/concat=n=2/g) ?? []).length).toBe(tl.shots.length - 1 - expected.length);
    expect(graph).toContain(`trim=duration=${tl.duration.toFixed(6)}`);
  });

  it('maps dip transitions to fadeblack / fadewhite', () => {
    const s = clone(spec);
    s.shots[2].transitionOut = { type: 'dip-to-black', duration: 0.4 };
    s.shots[3].transitionOut = { type: 'dip-to-white', duration: 0.3 };
    const { graph } = buildVideoGraph(buildTimeline(s), { width: 1080, height: 1920 });
    expect(graph).toContain('transition=fadeblack');
    expect(graph).toContain('transition=fadewhite');
  });
});
