import { describe, expect, it } from 'vitest';
import { validateSpec } from '../src/engines/story/validate.js';
import { parseProductionSpec } from '../src/core/schema.js';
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
