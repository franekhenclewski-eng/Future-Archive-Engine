import { describe, expect, it } from 'vitest';
import { captionSyncIssues, classifyNarrationLine } from '../src/engines/qc/analysis.js';
import { buildSubtitles } from '../src/engines/editing/subtitles.js';
import { buildTimeline } from '../src/core/timeline.js';
import type { PlacedLine } from '../src/engines/audio/narration.js';
import { loadArchive001 } from './helpers.js';

const script = [
  { lineId: 'S01-0', spoken: 'The station went quiet on the fourteenth of March.' },
  { lineId: 'S02-0', spoken: 'Nobody answered the second call.' },
  { lineId: 'S03-0', spoken: 'The device was still warm when they found it.' },
];
const others = (id: string) => script.filter((l) => l.lineId !== id);

describe('narration line verification', () => {
  it('accepts a correct line and tolerates small mishearings', () => {
    expect(classifyNarrationLine(script[0], 'The station went quiet on the fourteenth of March.', others('S01-0')).verdict).toBe('ok');
    expect(classifyNarrationLine(script[0], 'the station went quite on the 14th of march', others('S01-0')).verdict).toBe('ok');
  });

  it('detects a missing line', () => {
    expect(classifyNarrationLine(script[1], '', others('S02-0')).verdict).toBe('missing');
    expect(classifyNarrationLine(script[1], 'uh', others('S02-0')).verdict).toBe('missing');
  });

  it('detects a truncated line', () => {
    const v = classifyNarrationLine(script[2], 'The device was still warm', others('S03-0'));
    expect(v.verdict).toBe('truncated');
    expect(v.detail).toMatch(/they found it/);
  });

  it('detects a duplicated line', () => {
    expect(classifyNarrationLine(script[1], 'Nobody answered the second call. Nobody answered the second call.', others('S02-0')).verdict).toBe('duplicated');
  });

  it('detects audio that belongs to another line', () => {
    const v = classifyNarrationLine(script[1], 'The device was still warm when they found it.', others('S02-0'));
    expect(v.verdict).toBe('misassigned');
    expect(v.detail).toMatch(/S03-0/);
  });

  it('calls a badly heard but complete line unclear, not broken', () => {
    expect(classifyNarrationLine(script[2], 'a vice wars steel warm when de found it', others('S03-0')).verdict).toBe('unclear');
  });
});

describe('caption sync', () => {
  it('flags uncaptioned, early and short captions', () => {
    const lines = [
      { lineId: 'a', start: 1, end: 3 },
      { lineId: 'b', start: 4, end: 6 },
      { lineId: 'c', start: 7, end: 9 },
    ];
    const caps = [
      { start: 1, end: 3 },
      { start: 3.5, end: 6 },
    ];
    const issues = captionSyncIssues(lines, caps);
    expect(issues.some((i) => i.startsWith('b: caption starts'))).toBe(true);
    expect(issues.some((i) => i.startsWith('c: no caption'))).toBe(true);
    expect(issues.some((i) => i.startsWith('a'))).toBe(false);
  });

  it('the subtitle builder keeps ARCHIVE 001 captions in sync with placed narration', () => {
    const spec = loadArchive001();
    const tl = buildTimeline(spec);
    const lines: PlacedLine[] = spec.shots.flatMap((s, i) =>
      s.narration.map((n, j) => {
        const start = tl.shots[i].start + n.at;
        const end = start + Math.min(2.4, tl.shots[i].duration - n.at - 0.2);
        return {
          lineId: `${s.id}-${j}`,
          shotId: s.id,
          text: n.text,
          spoken: n.spoken ?? n.text,
          start,
          end,
          windowEnd: end + 0.2,
          tempo: 1,
          file: '',
          provider: 'kokoro',
          tier: 'neural',
          production: true,
          pauses: [],
        };
      }),
    );
    const { boxes } = buildSubtitles(spec, tl, lines);
    expect(
      captionSyncIssues(
        lines,
        boxes.filter((b) => b.kind === 'caption'),
      ),
    ).toEqual([]);
  });
});
