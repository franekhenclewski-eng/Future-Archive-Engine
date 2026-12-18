import { describe, expect, it } from 'vitest';
import { validateSpec } from '../src/engines/story/validate.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { QUALITY } from '../src/engines/render/index.js';
import { DELIVERY_VIDEO_ARGS } from '../src/lib/media/encoding.js';
import { clone, loadArchive001 } from './helpers.js';

const errors = (spec: ReturnType<typeof loadArchive001>) => validateSpec(spec).filter((i) => i.severity === 'error');

describe('story validation', () => {
  const spec = loadArchive001();

  it('ARCHIVE 001 parses and validates without errors or warnings', () => {
    expect(validateSpec(spec)).toEqual([]);
  });

  it('warns when an insert shot is marked low-key (documents and screens must read)', () => {
    const s = clone(spec);
    const insert = s.shots.find((x) => x.camera.size === 'insert')!;
    insert.lighting.intent = 'low-key';
    expect(validateSpec(s).some((i) => i.severity === 'warning' && i.shot === insert.id && /low-key/.test(i.message))).toBe(true);
  });

  it('rejects a film that does not open with the hook', () => {
    const s = clone(spec);
    s.shots[0].beat = 'setup';
    expect(errors(s).some((e) => /hook/.test(e.message))).toBe(true);
  });

  it('rejects a story that regresses (climax before escalation)', () => {
    const s = clone(spec);
    s.shots[6].beat = 'climax';
    s.shots[7].beat = 'escalation';
    expect(errors(s).some((e) => /escalate/.test(e.message))).toBe(true);
  });

  it('rejects unknown anchors, props, sounds and controls', () => {
    const s = clone(spec);
    s.shots[4].props[0].asset = 'flux-capacitor';
    s.shots[3].characters[0].at = 'nowhere';
    s.shots[2].audio.sfx.push({ id: 'laser-pew', at: 1, gain: 0 });
    s.shots[7].tracks['lab.warpdrive'] = [[0, 1]];
    const msgs = errors(s)
      .map((e) => e.message)
      .join('\n');
    expect(msgs).toMatch(/unknown prop asset "flux-capacitor"/);
    expect(msgs).toMatch(/unknown anchor "nowhere"/);
    expect(msgs).toMatch(/unknown sfx "laser-pew"/);
    expect(msgs).toMatch(/lab\.warpdrive/);
  });

  it('rejects targets that are not in the shot', () => {
    const s = clone(spec);
    s.shots[1].camera.rig = { type: 'static', position: [0, 1.6, 4], target: '@unit7' };
    expect(errors(s).some((e) => /not in this shot/.test(e.message))).toBe(true);
  });

  it('rejects films outside the 30–45 s window', () => {
    const s = clone(spec);
    s.shots[0].duration = 12;
    expect(errors(s).some((e) => /outside 30–45/.test(e.message))).toBe(true);
  });

  it('rejects narration that is too dense to be spoken', () => {
    const s = clone(spec);
    s.shots.forEach((sh) => sh.narration.forEach((n) => (n.text = n.spoken = 'word '.repeat(14).trim())));
    expect(errors(s).some((e) => /density/.test(e.message))).toBe(true);
  });

  it('schema rejects malformed shots', () => {
    const raw = clone(spec) as unknown as { shots: Array<{ id: string; camera: { lens: number } }> };
    raw.shots[0].id = 'shot-1';
    expect(() => parseProductionSpec(raw)).toThrow();
    const raw2 = clone(spec) as unknown as { shots: Array<{ camera: { lens: number } }> };
    raw2.shots[0].camera.lens = 4;
    expect(() => parseProductionSpec(raw2)).toThrow();
  });
});

describe('character action rules (v2)', () => {
  it('rejects device actions without a target and writing without a board', async () => {
    const { validateSpec } = await import('../src/engines/story/validate.js');
    const { parseProductionSpec } = await import('../src/core/schema.js');
    const fs = await import('node:fs');
    const raw = JSON.parse(fs.readFileSync('projects/archive-001-the-last-signal/project.json', 'utf8'));
    const s4 = raw.shots.find((s: { id: string }) => s.id === 'S04');
    s4.characters[0].actions = [
      { clip: 'press', start: 0 },
      { clip: 'write', start: 1 },
    ];
    const msgs = validateSpec(parseProductionSpec(raw)).map((i) => i.message);
    expect(msgs.some((m) => m.includes('press needs a target'))).toBe(true);
    expect(msgs.some((m) => m.includes('holds no clipboard'))).toBe(true);
  });
});

describe('film format (spec.format)', () => {
  const spec = loadArchive001();
  const formatErrors = (f: Partial<typeof spec.format>) => {
    const s = clone(spec);
    Object.assign(s.format, f);
    return errors(s)
      .map((e) => e.message)
      .filter((m) => m.startsWith('format '));
  };

  it('rejects a width:height the renderers do not draw (compose would stretch it)', () => {
    expect(formatErrors({ width: 1920, height: 1080 })).toEqual([expect.stringMatching(/^format 1920x1080 is not the aspect the renderers draw .*final 1080x1920.*stretch/)]);
    expect(formatErrors({ width: 1080, height: 1080 })).toHaveLength(1);
    expect(formatErrors({ width: 1080, height: 1350 })).toHaveLength(1);
  });

  it('takes the aspect from the quality tiers: every tier size, and other sizes of that aspect, are accepted', () => {
    for (const q of Object.values(QUALITY)) expect(formatErrors({ width: q.width, height: q.height })).toEqual([]);
    expect(formatErrors({ width: 720, height: 1280 })).toEqual([]);
  });

  it('rejects a width or height that is not positive', () => {
    expect(formatErrors({ width: 0, height: 0 })).toEqual(['format 0x0: width and height must be positive']);
    expect(formatErrors({ width: -1080, height: -1920 })).toEqual(['format -1080x-1920: width and height must be positive']);
  });

  it('rejects an odd width or height: the delivery encode is 4:2:0 and libx264 refuses it only at compose, after every shot has rendered', () => {
    expect(DELIVERY_VIDEO_ARGS[DELIVERY_VIDEO_ARGS.indexOf('-pix_fmt') + 1]).toBe('yuv420p');
    // 1089x1936 and 27x48 are exactly 9:16 (121 and 3 times 9:16): only the odd width is wrong
    expect(formatErrors({ width: 1089, height: 1936 })).toEqual(['format 1089x1936: width and height must be even (the delivery encode is yuv420p, 4:2:0)']);
    expect(formatErrors({ width: 27, height: 48 })).toEqual(['format 27x48: width and height must be even (the delivery encode is yuv420p, 4:2:0)']);
  });

  it('rejects a frame larger than the H.264 level of the delivery encode allows: libx264 only warns and labels the stream with the level it breaks', () => {
    expect(DELIVERY_VIDEO_ARGS[DELIVERY_VIDEO_ARGS.indexOf('-level:v') + 1]).toBe('4.2');
    // H.264 Table A-1, level 4.2: 8,704 macroblocks (16x16) a frame. These are 9:16 and even, so only their size is wrong:
    // 1134x2016, the smallest such size above the limit, is 71x126 = 8,946 macroblocks
    for (const [width, height] of [
      [1134, 2016],
      [1152, 2048],
      [1440, 2560],
      [2160, 3840],
    ])
      expect(formatErrors({ width, height })).toEqual([expect.stringMatching(new RegExp(`^format ${width}x${height}: \\d+ macroblocks a frame, more than the 8704 of H\\.264 level 4\\.2`))]);
    // inside the level at every frame rate a film may have: the final size (68x120 = 8,160) and the largest even 9:16
    // size inside it, 1116x1984 (70x124 = 8,680)
    for (const fps of [24, 60]) {
      expect(formatErrors({ width: 1080, height: 1920, fps })).toEqual([]);
      expect(formatErrors({ width: 1116, height: 1984, fps })).toEqual([]);
    }
  });

  it('accepts whole frame rates from 24 to 60 and rejects any other', () => {
    for (const fps of [24, 25, 30, 48, 50, 60]) expect(formatErrors({ fps })).toEqual([]);
    for (const fps of [0, -30, 23, 61, 1000, 29.97]) expect(formatErrors({ fps })).toEqual([`format fps ${fps} is not a whole number from 24 to 60`]);
  });
});
