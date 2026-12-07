import { describe, expect, it } from 'vitest';
import { classifyRepeat, loadStoryboard, Storyboard, storyboardIssues } from '../src/pipeline/storyboard-test.js';

const FILE = 'testbeds/testbed-character-storyboard/storyboard.json';

describe('storyboard dev test', () => {
  it('the testbed storyboard parses and has no issues; it is a dev test on an e2e run, not an ARCHIVE film', () => {
    const sb = loadStoryboard(FILE);
    expect(sb.frames.map((f) => f.id)).toEqual(['F01', 'F02', 'F03', 'F04', 'F05', 'F06', 'F07', 'F08']);
    expect(sb.character.run).toMatch(/^config\/characters\/e2e\/runs\//);
    // vertical frames (shorts)
    expect(sb.render.height / sb.render.width).toBeCloseTo(16 / 9, 2);
  });

  it('refuses duplicate frames, unknown presets, props that do not fit the pose, ARCHIVE productions', () => {
    const base = loadStoryboard(FILE);
    const with_ = (over: Partial<Storyboard>) => storyboardIssues({ ...base, ...over }).join('; ');
    expect(with_({ frames: [base.frames[0]!, base.frames[0]!] })).toMatch(/used twice/);
    expect(with_({ set: { floor: 'nope@1.0.0', wall: base.set.wall } })).toMatch(/unknown material preset nope/);
    expect(with_({ frames: [{ ...base.frames[0]!, props: ['seat'] }] })).toMatch(/seat only under the sit pose/);
    expect(with_({ frames: [{ ...base.frames[0]!, props: ['desk'] }] })).toMatch(/desk or panel only/);
    expect(with_({ frames: [{ ...base.frames[0]!, hold: 'tablet-carry' }] })).toMatch(/held object only with the stand pose/);
    expect(with_({ frames: [{ ...base.frames[0]!, pose: 'stand', hold: 'tablet-read' }] })).toBe('');
    expect(with_({ character: { run: 'projects/archive-001-the-last-signal/project.json' } })).toMatch(/ARCHIVE/);
  });

  it('the schema refuses unknown poses and fields', () => {
    const raw = { ...loadStoryboard(FILE) } as Record<string, unknown>;
    expect(Storyboard.safeParse({ ...raw, frames: [{ id: 'F01', beat: '', pose: 'dance', framing: 'full', azimuth: 0, lens: 35 }] }).success).toBe(false);
    expect(Storyboard.safeParse({ ...raw, extra: 1 }).success).toBe(false);
  });

  it('a repeat is judged by the decoded pixels: PNG bytes can differ (metadata) with the same picture (Part IV fix)', () => {
    const prev = [
      { id: 'F01', cyclesSha256: 'a', cyclesPixelSha256: 'p1' },
      { id: 'F02', cyclesSha256: 'b', cyclesPixelSha256: 'p2' },
      { id: 'F03', cyclesSha256: 'c', cyclesPixelSha256: 'p3' },
      { id: 'F04', cyclesSha256: 'd' }, // an earlier report without pixel hashes
    ];
    const cur = [
      { id: 'F01', cyclesSha256: 'a', cyclesPixelSha256: 'p1' }, // same file
      { id: 'F02', cyclesSha256: 'B', cyclesPixelSha256: 'p2' }, // other bytes, same picture
      { id: 'F03', cyclesSha256: 'C', cyclesPixelSha256: 'P3' }, // another picture
      { id: 'F04', cyclesSha256: 'D', cyclesPixelSha256: 'p4' }, // cannot tell: compare the pixels
      { id: 'F05', cyclesSha256: 'e', cyclesPixelSha256: 'p5' }, // not in the earlier run
    ];
    expect(classifyRepeat(prev, cur)).toEqual({ identicalPixels: ['F01', 'F02'], identicalBytes: ['F01'], compare: ['F03', 'F04'], missing: ['F05'] });
  });
});
