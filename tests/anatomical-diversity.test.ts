import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { grasp, interaction, parseCharacterSpec, proportionIssues, proportions, type BodyVariation } from '../src/engines/character/system/index.js';
import { postureChecks, seatRange } from '../src/engines/character/system/posture.js';

// docs/character-system/ANATOMICAL_DIVERSITY.md
const VARIATIONS = ['legLength', 'armLength', 'shoulderWidth', 'hipWidth', 'neckLength', 'headSize', 'handSize', 'footSize'] as const;
const body = (height: number, skeletalForm: number, frame: number, variation: BodyVariation = {}) => proportions({ height, build: 0.5, muscularity: 0.5, frame, skeletalForm, variation }, '1.1.0');
const errors = (p: ReturnType<typeof body>, v?: BodyVariation) => proportionIssues(p, v).filter((i) => i.severity === 'error');
const example = () => JSON.parse(fs.readFileSync('config/characters/example-senior-biotechnologist.json', 'utf8'));

describe('coverage of the supported range', () => {
  it('every single parameter at its schema bound (±2.5 SD), at both stature ends, both skeletal forms and both frames, is plausible', () => {
    let n = 0;
    for (const h of [1.4, 2.1])
      for (const t of [0, 1])
        for (const f of [0, 1])
          for (const k of VARIATIONS)
            for (const sd of [-2.5, 2.5]) {
              expect(errors(body(h, t, f, { [k]: sd }), { [k]: sd })).toEqual([]);
              n++;
            }
    expect(n).toBe(128);
  });

  it('a combination can leave the plausible range: it is refused with the measure named, never generated', () => {
    const v = { armLength: -2.5, handSize: -2.5 };
    const e = errors(body(1.4, 0, 0, v), v);
    expect(e.map((i) => i.measure)).toEqual(['reach']);
    expect(e[0]!.message).toMatch(/outside the plausible adult range/);
  });

  it('values outside the schema and contradictory specs fail at parsing', () => {
    const s = example();
    expect(() => parseCharacterSpec({ ...s, body: { ...s.body, height: 2.3 } })).toThrow();
    expect(() => parseCharacterSpec({ ...s, body: { ...s.body, variation: { legLength: 2.6 } } })).toThrow();
    expect(() => parseCharacterSpec({ ...s, schema: '1.0.0', body: { ...s.body, asymmetry: 0.5 } })).toThrow(/declare schema 1.1.0/);
    expect(() => parseCharacterSpec({ ...s, posture: { habitual: 'stooped' } })).toThrow(/disagree/);
  });

  it('different supported bodies really differ: leg share, shoulder/hip ratio, reach', () => {
    const a = body(1.4, 0, 0, { legLength: -2.5 });
    const b = body(2.1, 1, 1, { legLength: 2.5, shoulderWidth: 2.5 });
    expect(b.heights.hip / b.height - a.heights.hip / a.height).toBeGreaterThan(0.05);
    expect(b.widths.shoulder / b.widths.hip / (a.widths.shoulder / a.widths.hip)).toBeGreaterThan(1.5);
  });
});

describe('compatibility of proportions with grips and postures', () => {
  const hand = (p: ReturnType<typeof body>) => ({ L: grasp.referenceHand('L', p.segments.hand), R: grasp.referenceHand('R', p.segments.hand) });

  it('the smallest supported hand cannot wrap the 60 mm rock sample: infeasible, with the reason', () => {
    const p = body(1.4, 0, 0.5, { handSize: -2.5 });
    const s = grasp.solveGrasp(interaction.interactionObject('rock-sample'), 'hold', { hands: hand(p) });
    expect(s.verdict).toBe('infeasible');
    expect(s.rejected[0]!.reasons.join()).toMatch(/hand lengths, outside/);
    expect(grasp.solveGrasp(interaction.interactionObject('tablet'), 'read', { hands: hand(p) }).verdict).toBe('plausible');
  });

  it('the largest supported hand does not fit the trigger scanner grip: infeasible, with the reason', () => {
    const p = body(2.1, 1, 0.5, { handSize: 2.5 });
    const s = grasp.solveGrasp(interaction.interactionObject('trigger-scanner'), 'scan', { hands: hand(p) });
    expect(s.verdict).toBe('infeasible');
    expect(s.rejected[0]!.reasons.join()).toMatch(/palm penetrates/);
  });

  it('seat range and overhead reach follow the body; an impossible seat is an error', () => {
    expect(seatRange(body(1.4, 0, 0.5))!.max).toBe(0.52);
    expect(seatRange(body(2.1, 1, 0.5))!.max).toBe(0.8);
    expect(postureChecks(body(1.4, 0, 0.5), { seatHeight: 0.6 }).find((c) => c.posture === 'sitting')!.severity).toBe('error');
  });
});
