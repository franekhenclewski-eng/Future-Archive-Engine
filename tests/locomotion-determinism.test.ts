/**
 * Locomotion 2.0.0 is a function of shot time only (design §1.1, M5): the plan takes no fps, `sampleAt` keeps no state,
 * so a frame is the same number whatever the frame rate, the first rendered frame (a resumed render), the order of
 * evaluation, or a plan that went through JSON (the Blender exporter's path). The same holds for the whole way from a
 * production spec to its plans (`planShot`, `planInputs`), where the frame rate is an input.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { shotEndSeconds } from '../src/core/timeline.js';
import { planInputs, planShot } from '../src/engines/character/index.js';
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

describe('from the production spec to the plan (planInputs, planShot)', () => {
  const FPS = [24, 25, 30, 60];
  /** A committed spec at `fps`, changed by `edit`. */
  function spec(dir: string, fps: number, edit: (s: any) => void = () => {}): ProductionSpec {
    const s = JSON.parse(fs.readFileSync(`${dir}/project.json`, 'utf8'));
    s.format.fps = fps;
    edit(s);
    return parseProductionSpec(s);
  }
  const film = (fps: number, edit?: (s: any) => void) => spec('testbeds/testbed-production-film', fps, edit);
  const index = (s: ProductionSpec, id: string) => s.shots.findIndex((x) => x.id === id);

  it('inputs, horizon and plans are identical at 24, 25, 30 and 60 fps for every shot of a film with a dissolve (F1, F2)', () => {
    const ref = film(30);
    expect(ref.shots.some((s) => s.transitionOut.type === 'dissolve' && s.characters.length > 0)).toBe(true);
    ref.shots.forEach((s, i) => {
      const inputs = JSON.stringify(planInputs(ref, i));
      const plans = JSON.stringify(planShot(ref, i));
      for (const fps of FPS) {
        expect(JSON.stringify(planInputs(film(fps), i)) === inputs, `${s.id} inputs at ${fps} fps`).toBe(true);
        expect(JSON.stringify(planShot(film(fps), i)) === plans, `${s.id} plans at ${fps} fps`).toBe(true);
      }
    });
  });

  it('walks that start between frames, in a shot of 2.6 s with a 0.35 s dissolve, have one plan at every fps (F1, F2)', () => {
    for (const start of [0, 0.013, 0.35, 0.5, 1.0]) {
      const at = (fps: number) =>
        film(fps, (s) => {
          const shot = s.shots.find((x: any) => x.id === 'S02');
          shot.transitionOut = { type: 'dissolve', duration: 0.35 };
          shot.characters.find((c: any) => c.cast === 'researcher').actions[0].start = start;
        });
      const planned = FPS.map((fps) => planShot(at(fps), index(at(fps), 'S02')).plans);
      expect(planned[0].researcher.walks[0].start).toBe(start);
      for (const p of planned) expect(JSON.stringify(p) === JSON.stringify(planned[0]), `start ${start}`).toBe(true);
      const plan = planned[0].researcher;
      for (const t of [0.5, 1, 2, 2.95]) expect(sampleAt(plan, t, 'procedural')).toEqual(sampleAt(planned[3].researcher, t, 'procedural'));
    }
  });

  it('the horizon is one second after the shot end (with its dissolve) or after the last arrival, in spec seconds (F1)', () => {
    const f = film(25);
    const s04 = index(f, 'S04');
    expect(shotEndSeconds(f, s04)).toBeCloseTo(1.6 + 0.5, 12);
    for (const p of Object.values(planShot(f, s04).plans)) expect(p.horizon).toBeCloseTo(1.6 + 0.5 + 1, 5);
    // the last shot has no handle, a cut neither
    expect(shotEndSeconds(f, f.shots.length - 1)).toBe(f.shots[f.shots.length - 1].duration);
    expect(shotEndSeconds(f, index(f, 'S02'))).toBe(2.6);
    // a walk that arrives after the shot: planned to its end, and every character of the shot has the same horizon
    const late = film(25, (s) => {
      const shot = s.shots.find((x: any) => x.id === 'S02');
      shot.duration = 1.2;
    });
    const { plans } = planShot(late, index(late, 'S02'));
    const arrival = plans.researcher.walks[0].tArrive;
    expect(arrival).toBeGreaterThan(1.2);
    for (const p of Object.values(plans)) expect(p.horizon).toBeCloseTo(arrival + 1, 5);
  });
});
