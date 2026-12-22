/**
 * Locomotion 2.0.0 is a function of shot time only (design §1.1, M5): the plan takes no fps, `sampleAt` keeps no state,
 * so a frame is the same number whatever the frame rate, the first rendered frame (a resumed render), the order of
 * evaluation, or a plan that went through JSON (the Blender exporter's path).
 */
import { describe, expect, it } from 'vitest';
import { sampleAt, type CharacterPlan, type Drawer } from '../src/engines/character/gait/index.js';
import { synthetic, type SyntheticOpts } from './helpers/gait-fixtures.js';

const SCENES: Record<string, SyntheticOpts> = {
  'corner walk into a facing action': {
    actions: [
      {
        clip: 'walk',
        start: 0.4,
        speed: 1.1,
        path: [
          [0, 0, 2.2],
          [1.6, 0, 3.4],
        ],
      },
      { clip: 'point', start: 4.2, end: 6, target: [3, 1.2, 2] },
    ],
    horizon: 7,
  },
  'turn in place then walk': {
    actions: [
      { clip: 'turn', start: 0.3, target: [-2, 1.5, 0.5] },
      { clip: 'walk', start: 3.2, speed: 0.8, path: [[-2, 0, 0.6]] },
    ],
    horizon: 9,
  },
};

const sameNumbers = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function frames(plan: CharacterPlan, fps: number, drawer: Drawer, order: 'forward' | 'reverse' | 'shuffled', from = 0): string[] {
  const n = Math.floor(plan.horizon * fps);
  const idx = Array.from({ length: n - from + 1 }, (_, k) => k + from);
  if (order === 'reverse') idx.reverse();
  if (order === 'shuffled') for (let k = idx.length - 1; k > 0; k--) [idx[k], idx[(k * 7919) % (k + 1)]] = [idx[(k * 7919) % (k + 1)], idx[k]];
  const out: string[] = new Array(n + 1);
  for (const f of idx) out[f] = JSON.stringify(sampleAt(plan, f / fps, drawer));
  return out.slice(from);
}

describe('locomotion determinism', () => {
  for (const [name, opts] of Object.entries(SCENES))
    describe(name, () => {
      const plan = synthetic(opts);
      const fresh = synthetic(opts);
      const thawed = JSON.parse(JSON.stringify(plan)) as CharacterPlan;

      it('two builds are identical', () => expect(sameNumbers(plan, fresh)).toBe(true));

      it.each([24, 25, 30, 60])('%i fps: forward, reverse, shuffled, resumed and thawed evaluation agree', (fps) => {
        for (const drawer of ['procedural', 'identity'] as const) {
          const ref = frames(plan, fps, drawer, 'forward');
          expect(frames(fresh, fps, drawer, 'reverse')).toEqual(ref);
          expect(frames(thawed, fps, drawer, 'shuffled')).toEqual(ref);
          const from = Math.floor(ref.length / 3);
          expect(frames(plan, fps, drawer, 'forward', from)).toEqual(ref.slice(from));
        }
      });

      it('the same instant at different frame rates is the same sample (1 s, 2 s, 3 s)', () => {
        for (const s of [1, 2, 3]) {
          const ref = JSON.stringify(sampleAt(plan, s, 'procedural'));
          for (const fps of [24, 25, 30, 60]) expect(JSON.stringify(sampleAt(plan, (s * fps) / fps, 'procedural'))).toBe(ref);
        }
      });
    });
});
