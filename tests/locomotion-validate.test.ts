/**
 * The validator's locomotion rules (src/engines/story/locomotion.ts, docs/FOOT_CONTACT.md) and the shared `@` target
 * contract (render/library/catalog.ts resolveTarget). An unpinned spec is planned as rendering plans it; a pinned one
 * (ARCHIVE 001–003) keeps legacy locomotion and validates as before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { validateSpec } from '../src/engines/story/validate.js';
import { locomotionIssues } from '../src/engines/story/locomotion.js';
import { resolveTarget } from '../src/engines/render/index.js';
import { CAST_TARGET_PARTS, ENV_TARGETS, PROP_TARGETS } from '../src/engines/render/library/catalog.js';
import { pinned } from './helpers/pinned.js';

const raw = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
const FILM = 'testbeds/testbed-production-film';
/** testbed-production-film (unpinned), changed by `edit` */
function film(edit: (s: any) => void = () => {}): ProductionSpec {
  const s = raw(FILM);
  edit(s);
  return parseProductionSpec(s);
}
const shot = (s: any, id: string) => s.shots.find((x: any) => x.id === id);
const researcher = (s: any, id: string) => shot(s, id).characters.find((c: any) => c.cast === 'researcher');
const errors = (spec: ProductionSpec) => validateSpec(spec).filter((i) => i.severity === 'error');

describe('locomotion validation: unpinned productions are planned', () => {
  it('the production film validates with one locomotion warning: S02 arrives 0.22 s late (cruise capped at 1.15 × speed)', () => {
    const spec = film();
    expect(errors(spec)).toEqual([]);
    const loco = locomotionIssues(spec);
    expect(loco.filter((i) => i.severity !== 'note')).toEqual([{ severity: 'warning', shot: 'S02', message: 'researcher: walk arrives at 2.37s, +0.22s from its authored 2.15s' }]);
    expect(loco.filter((i) => i.severity === 'note').map((i) => i.message)).toEqual(['researcher: walk at 0s cruises at 1.06 m/s, 15.0 % from its authored 0.92 m/s, to keep its arrival']);
  });

  /** the researcher of S02, `dur` seconds long, from `at` through `to` on the floor of the control centre */
  const aisle = (at: [number, number, number], to: [number, number, number], dur = 9) =>
    film((s) => {
      const r = researcher(s, 'S02');
      shot(s, 'S02').duration = dur;
      r.at = at;
      r.actions = [{ clip: 'walk', start: 0, path: [to] }];
    });

  it('accepts a walk over the steps of an aisle, up and down, and names what it cannot walk', () => {
    const S02 = (spec: ProductionSpec) =>
      errors(spec)
        .filter((i) => i.shot === 'S02')
        .map((i) => i.message);
    expect(S02(aisle([7.2, 0.35, -2.2], [7.2, 0, -5]))).toEqual([]);
    expect(S02(aisle([7.2, 0, -5], [7.2, 0.35, -2.2]))).toEqual([]);
    // off the front of the tier beside the steps: the reason alone, not what follows from it
    expect(S02(aisle([5, 0.35, -2.2], [5, 0, -5]))).toEqual(['researcher: walk at 0s has a riser of 350 mm in its way (a step is at most 200 mm)']);
    // a walk that ends on the steps has no place for both feet
    expect(S02(aisle([7.2, 0, -5], [7.2, 0.175, -3.8]))).toContainEqual(
      expect.stringMatching(/^researcher: footprint [LR] at \(7\.\d\d, -3\.80\) is partly inside a floor 175 mm higher \(a level edge under the foot\)$/),
    );
  });

  it('refuses a footprint that is not on the floor with its whole sole (K1: both tips were 120 mm inside a platform, accepted with a warning)', () => {
    const lab = (z: number) =>
      film((s) => {
        const s5 = shot(s, 'S05');
        s5.environment.template = 'lab-interior';
        s5.characters = [{ ...s5.characters[0], at: [0, 0, 1.2], holding: 'none', grip: undefined, actions: [{ clip: 'walk', start: 0, path: [[0, 0, z]] }] }];
      });
    const S05 = (spec: ProductionSpec) => locomotionIssues(spec).filter((i) => i.shot === 'S05' && i.severity === 'error' && /floor/.test(i.message));
    const found = S05(lab(-0.95)).map((i) => i.message);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]).toMatch(/^researcher: footprint [LR] at \(-?0\.1\d?, -0\.95\) is partly inside a floor 120 mm higher \(a level edge under the foot\)$/);
    expect(errors(lab(-0.95)).some((i) => i.shot === 'S05' && /partly inside a floor/.test(i.message))).toBe(true);
    expect(S05(lab(-0.8))).toEqual([]);
  });

  it('accepts a walk down from the 0.12 m platform of the laboratory, and up onto it (LX-12: refused until the gait took steps)', () => {
    const walk = (from: [number, number, number], to: [number, number, number]) => {
      const spec = film((s) => {
        const s5 = shot(s, 'S05');
        s5.environment.template = 'lab-interior';
        s5.characters = [{ ...s5.characters[0], at: from, holding: 'none', grip: undefined, actions: [{ clip: 'walk', start: 0, path: [to] }] }];
      });
      return errors(spec)
        .filter((i) => i.shot === 'S05')
        .map((i) => i.message);
    };
    expect(walk([0, 0.12, -1.5], [0, 0, 1.2])).toEqual([]);
    expect(walk([0, 0, 1.2], [0, 0.12, -1.6])).toEqual([]);
    expect(walk([0, 0, 0.4], [0, 0, -0.4])).toEqual([]);
    // off its edge and to a stop 0.4 m behind it: no number of steps fits
    expect(walk([0, 0.12, -1.5], [0, 0, -0.8])).toEqual([expect.stringMatching(/^researcher: walk at 0s \(0\.70 m\) cannot be stepped: its best fit needs 1\d\d % of the cadence of its speed$/)]);
  });

  it('refuses walk speeds outside the character band: 0.05 m/s (a shuffle) and 2.5 m/s (a run, which has to be asked for)', () => {
    for (const v of [0.05, 2.5]) {
      const spec = film((s) => (researcher(s, 'S02').actions[0].speed = v / 0.92));
      const e = errors(spec).filter((i) => i.shot === 'S02');
      expect(e.map((i) => i.message)).toEqual([
        expect.stringMatching(
          new RegExp(
            `^researcher walks at ${v.toFixed(2)} m/s \\(walk at 0s\\): outside the walking band 0\\.30–1\\.\\d\\d m/s of this character${v > 2 ? '; to run, give the walk "gait": "run"' : ''}$`,
          ),
        ),
      ]);
    }
  });

  it('refuses a walk whose footprints the legs cannot reach without crouching (K8: accepted before)', () => {
    // a recoil during the walk holds the pelvis behind the feet (validateSpec refuses it by its own rule as well)
    const spec = film((s) => researcher(s, 'S02').actions.push({ clip: 'recoil', start: 0 }));
    const S02 = locomotionIssues(spec).filter((i) => i.shot === 'S02' && i.severity === 'error' && /pelvis/.test(i.message));
    expect(S02.map((i) => i.message)).toEqual([expect.stringMatching(/^researcher: walk at 0s needs a pelvis drop of \d+\.\d % of the height to reach its footprints \(limit 4 %\)$/)]);
  });

  it('refuses a walk that would arrive after the shot ends where legacy arrived inside it', () => {
    const spec = film((s) => (shot(s, 'S02').duration = 2.2)); // legacy arrival 2.15 s ≤ 2.2 s < planned 2.37 s
    expect(errors(spec).map((i) => i.message)).toContain('researcher: walk arrives at 2.37s, after the shot ends (2.20s), +0.22s from its authored 2.15s');
    // a walk already cut mid-walk in legacy (arrival after the shot end there too) is not an error
    expect(errors(film((s) => (shot(s, 'S02').duration = 2.0)))).toEqual([]);
  });

  it('refuses a walk `end` the plan cannot meet at a walking speed, naming the earliest feasible end', () => {
    const spec = film((s) => (researcher(s, 'S02').actions[0].end = 1.5));
    expect(errors(spec).map((i) => i.message)).toEqual(['researcher: walk at 0s cannot end at 1.5s (earliest feasible end 2.37s at a walking speed)']);
    // a feasible end (after the earliest, 2.37 s) is met exactly: no issue at all
    expect(locomotionIssues(film((s) => (researcher(s, 'S02').actions[0].end = 2.5))).filter((i) => i.severity !== 'note')).toEqual([]);
  });

  describe('changes of speed inside a walk (`pace`)', () => {
    /** the researcher of S02 walks 5 m through two path points at 0.8 m/s, changed by `edit` */
    const paced = (edit: (walk: any) => void) =>
      film((s) => {
        const r = researcher(s, 'S02');
        shot(s, 'S02').duration = 9;
        r.at = [-3, 0, -5];
        r.actions = [
          {
            clip: 'walk',
            start: 0,
            speed: 0.8,
            path: [
              [-1.5, 0, -5],
              [0.5, 0, -5],
              [2, 0, -5],
            ],
          },
        ];
        edit(r.actions[0]);
      });
    const S02 = (spec: ProductionSpec) => locomotionIssues(spec).filter((i) => i.shot === 'S02' && i.severity !== 'note');
    const pace =
      (...p: Array<[number, number]>) =>
      (w: any) =>
        (w.pace = p.map(([from, speed]) => ({ from, speed })));

    it('accepts 0.8, 1.2, 0.8 m/s in one walk', () => {
      const spec = paced(pace([0, 1.2], [1, 0.8]));
      expect(S02(spec)).toEqual([]);
      expect(errors(spec).filter((i) => i.shot === 'S02')).toEqual([]);
    });

    it('refuses a speed outside the band of the character, naming the path point', () => {
      const e = S02(paced(pace([0, 2.6])));
      expect(e.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual([
        expect.stringMatching(
          /^researcher walks at 2\.39 m\/s from path point 0 on \(walk at 0s\): outside the walking band 0\.30–1\.\d\d m\/s of this character; to run, give the walk "gait": "run"$/,
        ),
      ]);
    });

    it('refuses a change without room for its ramp', () => {
      const e = S02(
        paced((w) => {
          w.path = [
            [-2.6, 0, -5],
            [-2.2, 0, -5],
          ];
          pace([0, 1.3])(w);
        }),
      );
      expect(e.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual([
        'researcher: walk at 0s (0.80 m) has no room for its changes of speed: they are left out; give them a longer path or fewer speeds',
      ]);
    });

    it('refuses a speed from the last point, points that do not increase, pace on another action, and an unknown field', () => {
      const S = (spec: ProductionSpec) => errors(spec).flatMap((i) => (/pace/.test(i.message) ? [i.message] : []));
      expect(S(paced(pace([2, 1.1])))).toEqual(['researcher walk at 0s: "pace" from 2: the path has the points 0 to 2, and no speed starts at the last one']);
      expect(S(paced(pace([1, 1.1], [0, 0.9])))).toEqual(['researcher walk at 0s: the path points of "pace" must increase']);
      expect(
        S(
          paced((w) => {
            w.clip = 'look';
            w.target = [0, 1, 0];
            pace([0, 1])(w);
          }),
        ),
      ).toEqual(['researcher look has a "pace" (only a walk changes its speed)']);
      expect(() => paced((w) => (w.pace = [{ from: 0, speed: 1, gate: 'run' }]))).toThrow(/gate/);
      expect(() => paced((w) => (w.pace = [{ from: 0, speed: 1, gait: 'trot' }]))).toThrow(/gait/);
    });

    it('refuses pace in a production pinned to legacy locomotion', () => {
      const a = raw('projects/archive-001-the-last-signal');
      const w = shot(a, 'S03').characters[0].actions.find((x: any) => x.clip === 'walk');
      w.pace = [{ from: 0, speed: 1.1 }];
      expect(locomotionIssues(parseProductionSpec(a), { pins: [a.id] }).map((i) => `${i.severity} ${i.shot} ${i.message}`)).toEqual([
        'error S03 lead walks with "pace" in a production pinned to legacy locomotion 1.0.0 (legacy walks at one speed)',
      ]);
    });
  });

  describe('a run (`gait`)', () => {
    /** the researcher alone in the service corridor (S05), `at` its south end, changed by `edit` */
    const corridor = (action: Record<string, unknown>, template = 'service-corridor', at: [number, number, number] = [0, 0, 2.5], duration = 12) =>
      film((s) => {
        const s5 = shot(s, 'S05');
        s5.environment.template = template;
        s5.duration = duration;
        if (template === 'service-corridor') s5.lighting.preset = 'normal';
        s5.characters = [{ ...s5.characters[0], at, rotationY: Math.PI, holding: 'none', grip: undefined, actions: [{ clip: 'walk', start: 0, ...action }] }];
      });
    const S05 = (spec: ProductionSpec) => locomotionIssues(spec).flatMap((i) => (i.shot === 'S05' && i.severity !== 'note' ? [`${i.severity}: ${i.message}`] : []));
    // (the researcher's own gait is 0.92 of the authored speed)
    const at = (v: number) => v / 0.92;
    const path = [[0, 0, -12]];

    /** what is said of a run or a walk over steps that arrives inside the shot, later than its speeds alone */
    const later = (why: string) => expect.stringMatching(new RegExp(`^warning: researcher: walk arrives at \\d+\\.\\d\\ds, \\+\\d+\\.\\d\\ds from the \\d+\\.\\d\\ds of its speeds alone: ${why}$`)); // prettier-ignore
    const STARTS = 'a run starts and stops as a walk';

    it('accepts 2.5 m/s where the walk says that it runs, and a run between two walks', () => {
      expect(S05(corridor({ path, speed: at(2.5), gait: 'run' }))).toEqual([later(STARTS)]);
      const paced = corridor({ path: [[0, 0, -0.5], [0, 0, -9], [0, 0, -14]], speed: at(1.25), pace: [{ from: 0, speed: at(2.5), gait: 'run' }, { from: 1, speed: at(1.25) }] }); // prettier-ignore
      expect(S05(paced)).toEqual([later(STARTS)]);
      expect(errors(paced).filter((i) => i.shot === 'S05')).toEqual([]);
    });

    it('holds a run to the band from the top of the walk of the character to 3 m/s, and says what to write instead', () => {
      expect(S05(corridor({ path, speed: at(1.2), gait: 'run' }))).toEqual([
        expect.stringMatching(/^error: researcher runs at 1\.20 m\/s \(walk at 0s\): outside the running band 1\.\d\d–3\.00 m\/s of this character; it walks at this speed, without "gait": "run"$/),
      ]);
      expect(S05(corridor({ path, speed: at(3.2), gait: 'run' }))).toEqual([
        expect.stringMatching(/^error: researcher runs at 3\.20 m\/s \(walk at 0s\): outside the running band 1\.\d\d–3\.00 m\/s of this character$/),
        later(STARTS),
      ]);
      // the band of the run begins where that of the walk ends
      const band = (m: string) => /band (\d\.\d\d)–(\d\.\d\d)/.exec(m)!.slice(1);
      const [walk] = S05(corridor({ path, speed: at(2.5) }));
      const [run] = S05(corridor({ path, speed: at(1.2), gait: 'run' }));
      expect(band(walk)[1]).toBe(band(run)[0]);
      // a speed of `pace` without a gait is one of a walk: it does not inherit the run of the action
      expect(
        S05(
          corridor({
            path: [
              [0, 0, -6],
              [0, 0, -12],
            ],
            speed: at(2.5),
            gait: 'run',
            pace: [{ from: 0, speed: at(2.2) }],
          }),
        ),
      ).toEqual([
        // prettier-ignore
        expect.stringMatching(/^error: researcher walks at 2\.20 m\/s from path point 0 on \(walk at 0s\): outside the walking band .*; to run, give the walk "gait": "run"$/),
        later(STARTS),
      ]);
    });

    // regression: a walk that takes the time it takes has no authored arrival, and one that ends after the shot was not reported
    it('refuses a run, and a walk over steps, that arrive after the shot although their speeds would not', () => {
      // 14.5 m at 2.5 m/s, and 0.25 s to come to rest: 6.05 s; the start as a walk and the two changes of gait take the rest
      const run = (duration: number) => S05(corridor({ path, speed: at(2.5), gait: 'run' }, 'service-corridor', [0, 0, 2.5], duration));
      expect(run(6.3)).toEqual([
        expect.stringMatching(/^error: researcher: walk arrives at 7\.\d\ds, after the shot ends \(6\.\d\ds\), \+\d\.\d\ds from the 6\.05s of its speeds alone: a run starts and stops as a walk$/),
      ]);
      expect(run(8)).toEqual([later(STARTS)]);
      // out of the picture while it runs: that is authored
      expect(run(4)).toEqual([]);
      const steps = (duration: number) => S05(corridor({ path: [[7.2, 0, -5]], speed: at(1.2) }, 'control-center', [7.2, 0.35, -1.6], duration));
      expect(steps(3.3)).toEqual([
        expect.stringMatching(
          /^error: researcher: walk arrives at \d\.\d\ds, after the shot ends \(3\.\d\ds\), \+\d\.\d\ds from the \d\.\d\ds of its speeds alone: steps are walked at their own pace \(0\.\d\d m\/s\)$/,
        ),
      ]);
      expect(steps(12)).toEqual([later('steps are walked at their own pace \\(0\\.\\d\\d m/s\\)')]);
    });

    // regression: 4 s later than its speeds, standing for two of them in the middle of the run, and nothing was said
    it('warns when a run or a flight of stairs takes longer than its speeds, and names what a corner costs', () => {
      const corner = (deg: number, legs: [number, number, number?], v = 2.4) => {
        let [x, z, h] = [0, 0, 0];
        const pts = legs.map((l, i) => {
          if (i) h += (deg * Math.PI) / 180;
          x += Math.sin(h) * l!;
          z += Math.cos(h) * l!;
          return [+x.toFixed(3), 0, +z.toFixed(3)];
        });
        // on the open floor of the research platform, which is wide enough for the corner
        return S05(corridor({ path: pts.map(([px, , pz]) => [px, 0, 2 + pz]), speed: at(v), gait: 'run' }, 'research-platform', [0, 0, 2], 14));
      };
      expect(corner(110, [5, 5])).toEqual([later(`${STARTS}, it stands at a corner from 3\\.\\d\\d to 5\\.\\d\\ds`)]);
      expect(corner(70, [5, 1.2, 3])).toEqual([later(`${STARTS}, it slows down to 0\\.\\d\\d m/s at a corner`)]);
      // a flight of 18 steps
      const up = S05(corridor({ path: [[-1.4, 3.17, -7.3]], speed: at(1) }, 'research-platform', [-1.4, 0, -0.4], 15));
      expect(up).toEqual([later('steps are walked at their own pace \\(0\\.\\d\\d m/s\\)')]);
      // an authored `end` at the time it needs says that the author knows
      const [said] = S05(corridor({ path, speed: at(2.5), gait: 'run' }));
      const arrives = +/arrives at ([\d.]+)s/.exec(said)![1];
      expect(S05(corridor({ path, speed: at(2.5), gait: 'run', end: arrives + 0.05 }))).toEqual([]);
    });

    it('refuses a run without room for two flights, and one over steps', () => {
      expect(S05(corridor({ path: [[0, 0, 0.9]], speed: at(2.5), gait: 'run' }))).toContainEqual(
        expect.stringMatching(/^error: researcher: walk at 0s \(1\.60 m\) has no room for its run.*; give it a longer path, or let it walk$/),
      );
      expect(S05(corridor({ path: [[7.2, 0, -5]], speed: at(2), gait: 'run' }, 'control-center', [7.2, 0.35, -2.2]))).toContainEqual(
        'error: researcher: walk at 0s runs over steps: a run needs a level floor; let it walk there',
      );
    });

    it('refuses `gait` on another action and in a production pinned to legacy locomotion', () => {
      const spec = film((s) => (researcher(s, 'S02').actions = [{ clip: 'look', start: 0, target: [0, 1, 0], gait: 'run' }]));
      expect(errors(spec).map((i) => i.message)).toContain('researcher look has a "gait" (only a walk has one)');
      const a = raw('projects/archive-001-the-last-signal');
      const w = shot(a, 'S03').characters[0].actions.find((x: any) => x.clip === 'walk');
      w.gait = 'run';
      expect(locomotionIssues(parseProductionSpec(a), { pins: [a.id] }).map((i) => `${i.severity} ${i.shot} ${i.message}`)).toEqual([
        'error S03 lead has a "gait" in a production pinned to legacy locomotion 1.0.0 (legacy only walks)',
      ]);
    });
  });

  describe('actions that move the body off its feet', () => {
    /** the researcher alone on the flat floor of the lab in S05 */
    const lab = (at: [number, number, number], actions: unknown[]) =>
      film((s) => {
        const s5 = shot(s, 'S05');
        s5.environment.template = 'lab-interior';
        s5.duration = 8;
        s5.characters = [{ ...s5.characters[0], at, rotationY: 0, holding: 'none', grip: undefined, actions }];
      });
    const S05 = (spec: ProductionSpec) => locomotionIssues(spec).flatMap((i) => (i.shot === 'S05' && i.severity !== 'note' ? [`${i.severity}: ${i.message}`] : []));

    it('accepts a kneel, a crouch and a recoil of a standing character', () => {
      expect(
        S05(
          lab(
            [0, 0, 1.5],
            [
              { clip: 'kneel', start: 0.3, end: 2 },
              { clip: 'crouch-inspect', start: 2.6, end: 4 },
              { clip: 'recoil', start: 4.8 },
            ],
          ),
        ),
      ).toEqual([]);
    });

    it('refuses a kneel or a crouch that overlaps a walk (the legs would walk and kneel at once)', () => {
      const walk = (start: number) => ({ clip: 'walk', start, speed: 1, path: [[0, 0, 2.5]] });
      expect(S05(lab([0, 0, 0.5], [walk(0), { clip: 'kneel', start: 1, end: 4 }]))).toContainEqual(
        expect.stringMatching(/^error: researcher: kneel at 1s overlaps a walk: the character stands from \d\.\d\ds on$/),
      );
      expect(S05(lab([0, 0, 0.5], [{ clip: 'crouch-inspect', start: 0.5, end: 4 }, walk(3)]))).toContainEqual(
        'error: researcher: crouch-inspect at 0.5s overlaps a walk: it must end before the walk at 3.00s',
      );
    });

    // regression: only an overlap that reached into the standing before or after the walk was seen
    it('refuses a kneel or a crouch that begins and ends while the character walks', () => {
      const walk = { clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 4]] };
      for (const clip of ['kneel', 'crouch-inspect'])
        expect(S05(lab([0, 0, 0], [walk, { clip, start: 2, end: 3.5 }])), clip).toEqual([
          expect.stringMatching(new RegExp(`^error: researcher: ${clip} at 2s overlaps a walk: the character walks from 0\\.\\d\\ds to \\d\\.\\d\\ds$`)),
        ]);
    });

    // regression: the feet were planned for one after the other and the body was drawn in both at once: the kneeling
    // knee went up to 0.96 m through the floor and jumped
    it('refuses a kneel or a crouch that begins before the one before it has ended', () => {
      const pair = (a: string, b: string, start: number) => S05(lab([0, 0, 1.5], [{ clip: a, start: 1, end: 4 }, { clip: b, start, end: start + 2 }])); // prettier-ignore
      for (const [a, b] of [
        ['kneel', 'kneel'],
        ['kneel', 'crouch-inspect'],
        ['crouch-inspect', 'kneel'],
        ['crouch-inspect', 'crouch-inspect'],
      ]) {
        expect(pair(a, b, 3), `${a}, ${b}`).toEqual([`error: researcher: ${b} at 3s overlaps the ${a} at 1s: the character stands up from that at 4.00s`]);
        expect(pair(a, b, 4), `${a}, then ${b}`).toEqual([]);
      }
    });

    // regression: the body was thrown back off the knee it rests on: the knee flipped by 876 mm, the leg went 323 mm into the floor
    it('refuses a recoil that begins during a kneel; one before it, after it or in a crouch is drawn', () => {
      const thrown = (clip: string, start: number) => S05(lab([0, 0, 1.5], [{ clip, start: 1.5, end: 3.4 }, { clip: 'recoil', start, end: start + 0.6 }].sort((a, b) => a.start - b.start))); // prettier-ignore
      for (const start of [1.5, 2, 3]) expect(thrown('kneel', start)).toEqual([`error: researcher: recoil at ${start}s overlaps the kneel at 1.5s: the character stands up from that at 3.40s`]);
      for (const start of [1, 3.4]) expect(thrown('kneel', start), `at ${start}`).toEqual([]);
      expect(thrown('crouch-inspect', 2)).toEqual([]);
    });

    // regression: in a chain of short kneels the rear foot was still on its way when the body was already down
    it('refuses a kneel that ends before the foot has stepped back and the knee is down, and names the time it needs', () => {
      const kneels = (...ends: number[]) => S05(lab([0, 0, 1.5], ends.map((end, k) => ({ clip: 'kneel', start: 1 + 2 * k, end })))); // prettier-ignore
      expect(kneels(1.8)).toEqual([]);
      expect(kneels(1.5, 4)).toEqual(['error: researcher: kneel at 1s: stepping back onto the knee and up again take 0.80 s: let it end at 1.80s or later']);
      // the foot that a recoil put back is still returning
      const late = S05(lab([0, 0, 1.5], [{ clip: 'recoil', start: 1, end: 2.4 }, { clip: 'kneel', start: 2.4, end: 3.2 }])); // prettier-ignore
      expect(late).toEqual([
        expect.stringMatching(/^error: researcher: kneel at 2\.4s: stepping back onto the knee and up again take \d\.\d\d s, with the step before it: let it end at 3\.\d\ds or later$/),
      ]);
    });

    // regression: a sit that began or ended inside a shot cut the pose, and nothing said so
    it('accepts a sit inside a shot, refuses one that cannot be planned and names the fix, and warns when a walk cuts it short', () => {
      const seat = [0, 0.5, 0.5];
      const under: [number, number, number] = [0, 0, 0.5];
      expect(S05(lab(under, [{ clip: 'sit', start: 0.5, end: 4, target: seat }]))).toEqual([]);
      expect(S05(lab(under, [{ clip: 'sit', start: 0.5, end: 1.5, target: seat }]))).toEqual([
        expect.stringMatching(/^error: researcher: sit at 0\.5s: sitting down and getting up again take, .*: let it end at \d\.\d\ds or later; .* or leave its end out to stay seated$/),
      ]);
      expect(S05(lab([0, 0, 1.6], [{ clip: 'sit', start: 0.5, target: seat }]))).toEqual([
        expect.stringMatching(/^error: researcher: sit at 0\.5s: the character stands 1\.10 m from the seat .* let it stand /),
      ]);
      const walk = { clip: 'walk', start: 2.2, speed: 1, path: [[0, 0, 2.5]] };
      expect(S05(lab(under, [{ clip: 'sit', start: 0, end: 2.2, target: seat }, walk]))).toContainEqual(
        expect.stringMatching(
          /^warning: researcher: sit at 0s ends at 1\.\d\ds so that the character can step back from its seat and walk in time; let it stand 0\.\d\d m in front of the seat, or walk later$/,
        ),
      );
    });

    it('warns when there is no floor for the balance step of a recoil', () => {
      // the receiver platform of the lab begins at z = -1.1
      expect(S05(lab([0, 0, -0.75], [{ clip: 'recoil', start: 1 }]))).toEqual([
        expect.stringMatching(/^warning: researcher: at 1\.00s the body moves 0\.\d\d m back over its heels and there is no level floor behind it for a balance step$/),
      ]);
    });
  });

  it('refuses a root-turning action aimed at a moving target; look may follow it', () => {
    const spec = film((s) => {
      const s5 = shot(s, 'S05');
      s5.environment.template = 'research-platform';
      s5.characters[0].at = [0, 0, 0];
      s5.characters[0].actions = [{ clip: 'turn', start: 0.3, target: '@probe' }];
    });
    const S05 = locomotionIssues(spec).filter((i) => i.shot === 'S05');
    expect(S05.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual([
      expect.stringMatching(/^researcher: turn at 0\.3s targets @probe, which moves: the root does not turn toward a moving target; aim it at a fixed point or use look$/),
    ]);
    const look = film((s) => {
      const s5 = shot(s, 'S05');
      s5.environment.template = 'research-platform';
      s5.characters[0].at = [0, 0, 0];
      s5.characters[0].actions = [{ clip: 'look', start: 0.3, target: '@probe' }];
    });
    expect(locomotionIssues(look).filter((i) => i.shot === 'S05' && i.severity === 'error')).toEqual([]);
  });

  it('animation.contact is a note in an unpinned production and an error (2 or 3) in a pinned one', () => {
    const unpinned = film((s) => (s.animation = { contact: 3 }));
    expect(errors(unpinned).filter((i) => /animation\.contact/.test(i.message))).toEqual([]);
    expect(locomotionIssues(unpinned).filter((i) => /animation\.contact/.test(i.message))).toEqual([
      { severity: 'note', message: 'animation.contact 3 is ignored since locomotion 2.0.0 (the plan locks every foot)' },
    ]);
    const a = raw('projects/archive-001-the-last-signal');
    a.animation = { contact: 3 };
    expect(pinned(a.id, () => errors(parseProductionSpec(a))).map((i) => i.message)).toEqual(['animation.contact 3 in a production pinned to legacy locomotion 1.0.0 (legacy keeps contact model 1)']);
  });
});

describe('locomotion validation: the protected productions', () => {
  // Appendix B of the design: the cruise changes that unpinning them made, and nothing else
  const NOTES: Record<string, string[]> = {
    'archive-001-the-last-signal': [
      'S03 lead: walk at 0s cruises at 1.04 m/s, 9.9 % from its authored 0.95 m/s, to keep its arrival',
      'S03 tech: walk at 0.3s cruises at 1.23 m/s, 11.9 % from its authored 1.10 m/s, to keep its arrival',
      'S06 lead: walk at 0s cruises at 0.88 m/s, 14.9 % from its authored 0.77 m/s, to keep its arrival',
    ],
    'archive-002-the-unsent-reply': [],
    'archive-003-the-third-signature': [
      'S01 lead: walk at 0s cruises at 1.14 m/s, 8.9 % from its authored 1.05 m/s, to keep its arrival',
      'S01 tech: walk at 0.35s cruises at 1.08 m/s, 8.3 % from its authored 1.00 m/s, to keep its arrival',
    ],
  };

  for (const id of PROTECTED_PRODUCTIONS)
    it(`${id}: no errors or warnings, only cruise notes; on the pin no locomotion rule would run`, () => {
      const spec = parseProductionSpec(raw(path.join('projects', id)));
      expect(errors(spec)).toEqual([]);
      const issues = locomotionIssues(spec);
      expect(issues.filter((i) => i.severity !== 'note')).toEqual([]);
      expect(issues.map((i) => `${i.shot} ${i.message}`)).toEqual(NOTES[id]);
      expect(locomotionIssues(spec, { pins: [id] })).toEqual([]);
    });
});

describe('@ targets: one table for the validator, the plan and the runtime', () => {
  const ctx = {
    props: [
      { id: 'unit7', asset: 'unit7', at: [1, 0, -2] as [number, number, number], rotationY: Math.PI / 2, scale: 2 },
      { id: 'crate1', asset: 'crate', at: [2, 0, -6] as [number, number, number] },
      { id: 'note1', asset: 'teleprinter-note', at: [0.5, 0.9, 0] as [number, number, number] },
    ],
    cast: [{ cast: 'lead', holding: 'tablet' }, { cast: 'tech' }],
  };
  const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));

  it('prop targets: the root +1 m in the world, the core and plate in the prop frame (rotated and scaled)', () => {
    const at = (ref: string) => {
      const r = resolveTarget('lab-interior', ref, ctx);
      if (r.kind !== 'static') throw new Error(r.kind);
      return r.position;
    };
    close(at('@unit7'), [1, 1, -2]);
    close(at('@unit7.core'), [1, 2.76, -2]);
    close(at('@unit7.plate'), [2, 0.44, -2]); // local (0, 0.22, 0.5) × 2, turned 90° about y: +z → +x
    close(at('@note1'), [0.5, 0.9, 0]);
  });

  it('environment targets: the eyepiece is fixed; the dish and the probe move', () => {
    expect(resolveTarget('observatory', '@telescope.eyepiece', ctx)).toEqual({ kind: 'static', position: [0, 1.4, 1.2] });
    expect(resolveTarget('array-exterior', '@array.dish', ctx)).toEqual({ kind: 'moving', ref: '@array.dish' });
    expect(resolveTarget('research-platform', '@probe', ctx)).toEqual({ kind: 'moving', ref: '@probe' });
  });

  it('cast targets: every part the rig registers; .prop only while holding something', () => {
    for (const part of ['', '.head', '.eyes', '.hand', '.handL', '.feet', '.prop']) expect(resolveTarget('lab-interior', `@lead${part}`, ctx)).toEqual({ kind: 'cast', cast: 'lead' });
    expect(() => resolveTarget('lab-interior', '@tech.prop', ctx)).toThrow(/tech holds nothing/);
    expect(() => resolveTarget('lab-interior', '@tech.knee', ctx)).toThrow(/a character target is @tech or @tech\./);
  });

  it('refuses what the runtime would not find: a prop without target points (@crate1), an unknown part, an absent id', () => {
    expect(() => resolveTarget('lab-interior', '@crate1', ctx)).toThrow(/prop crate1 \(crate\) has no target points/);
    expect(() => resolveTarget('lab-interior', '@unit7.lid', ctx)).toThrow(/has the targets @unit7, @unit7\.core, @unit7\.plate/);
    expect(() => resolveTarget('lab-interior', '@ghost', ctx)).toThrow(/not in this shot/);
    expect(() => resolveTarget('lab-interior', '@probe', ctx)).toThrow(/not in this shot/);
  });

  it('the validator refuses @crate1 (accepted before: every prop id passed the suffix table) and accepts @cast.handL', () => {
    const spec = film((s) => {
      const s3 = shot(s, 'S03');
      s3.props.push({ id: 'crate1', asset: 'crate', at: [2, 0, -6] });
      researcher(s, 'S03').actions[0].target = '@crate1';
      shot(s, 'S03').characters.find((c: any) => c.cast === 'operator').actions[0].target = '@researcher.handL';
    });
    expect(errors(spec).map((i) => i.message)).toEqual([expect.stringMatching(/^researcher look targets "@crate1" which is not in this shot: .*prop crate1 \(crate\) has no target points$/)]);
  });

  it('the last registration of a name wins, as in the runtime: the set, then the props, then the characters (F8)', () => {
    const at = (name: string, asset: string, id = name) => ({ props: [{ id, asset, at: [1, 0, 1] as [number, number, number] }], cast: [] });
    // a prop that registers the name replaces the set's moving probe and its fixed eyepiece; a prop without targets does not
    expect(resolveTarget('research-platform', '@probe', at('probe', 'unit7'))).toEqual({ kind: 'static', position: [1, 1, 1] });
    expect(resolveTarget('observatory', '@telescope.eyepiece', at('telescope.eyepiece', 'teleprinter-note'))).toEqual({ kind: 'static', position: [1, 0, 1] });
    expect(resolveTarget('research-platform', '@probe', at('probe', 'crate'))).toEqual({ kind: 'moving', ref: '@probe' });
    expect(resolveTarget('observatory', '@telescope.eyepiece', at('telescope', 'unit7'))).toEqual({ kind: 'static', position: [0, 1.4, 1.2] });
    // a character replaces both
    expect(resolveTarget('research-platform', '@probe', { ...at('probe', 'unit7'), cast: [{ cast: 'probe' }] })).toEqual({ kind: 'cast', cast: 'probe' });
    // the order the runtime builds in
    const main = fs.readFileSync('src/engines/render/runtime/main.ts', 'utf8');
    const order = ['env(ctx);', 'for (const p of shot.props)', 'ctx.placeProp(', 'addCharacter(ctx, c)'].map((x) => main.indexOf(x));
    expect(Math.min(...order)).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it('the validator refuses a prop or character named like a target of the set (F8: accepted before)', () => {
    const spec = (id: string, asset: string) =>
      film((s) => {
        const s5 = shot(s, 'S05');
        s5.environment.template = 'research-platform';
        s5.characters = [];
        s5.props = [{ id, asset, at: [0, 0, -6] }];
      });
    const S05 = (x: ProductionSpec) =>
      errors(x)
        .filter((i) => i.shot === 'S05' && /rename/.test(i.message))
        .map((i) => i.message);
    expect(S05(spec('probe', 'unit7'))).toEqual(['prop id "probe" is also the target "@probe" of the research-platform set: rename the prop']);
    expect(S05(spec('probe', 'crate'))).toEqual(['prop id "probe" is also the target "@probe" of the research-platform set: rename the prop']);
    expect(S05(spec('probe2', 'unit7'))).toEqual([]);
  });

  it('a prop placed at an @ target has its points there: the set, or a prop listed before it (F9)', () => {
    const note = (at: string, props: any[] = [], cast: any[] = []) => ({ props: [...props, { id: 'note9', asset: 'teleprinter-note', at }], cast });
    expect(resolveTarget('observatory', '@note9', note('@telescope.eyepiece'))).toEqual({ kind: 'static', position: [0, 1.4, 1.2] });
    const u7 = { id: 'u7', asset: 'unit7', at: [1, 0, -2], rotationY: 0, scale: 2 };
    expect(resolveTarget('lab-interior', '@note9', note('@u7.core', [u7]))).toEqual({ kind: 'static', position: [1, 2.76, -2] });
    // at a moving target: only the runtime knows where
    expect(resolveTarget('research-platform', '@note9', note('@probe'))).toEqual({ kind: 'moving', ref: '@note9' });
    // what is not there yet when the prop is built: a character, the prop itself, a later prop
    const refused = /prop note9 cannot be placed at "@\w+(\.\w+)?", which is no target of the set or of a prop listed before it/;
    expect(() => resolveTarget('lab-interior', '@note9', note('@lead.hand', [], [{ cast: 'lead' }]))).toThrow(refused);
    expect(() => resolveTarget('lab-interior', '@note9', note('@note9'))).toThrow(refused);
    expect(() => resolveTarget('lab-interior', '@note9', { props: [...note('@u7').props, u7 as any], cast: [] })).toThrow(refused);
  });

  it('the validator accepts a look at a prop placed at an @ target, and refuses a prop placed at a character (F9)', () => {
    const spec = (at: string) =>
      film((s) => {
        const s3 = shot(s, 'S03');
        s3.props.push({ id: 'u9', asset: 'unit7', at: [0, 0, -6] }, { id: 'note9', asset: 'teleprinter-note', at });
        researcher(s, 'S03').actions[0].target = '@note9';
      });
    const at = (ref: string) =>
      errors(spec(ref))
        .filter((i) => /note9/.test(i.message))
        .map((i) => i.message);
    expect(at('@u9.plate')).toEqual([]);
    expect(at('@operator')).toContain('prop note9 is placed at "@operator", which is no target of the set or of a prop listed before it');
  });

  it('agrees with the targets the runtime registers (source scan of ctx.targets.set)', () => {
    const src = (f: string) => fs.readFileSync(f, 'utf8');
    const envNames = new Set<string>();
    for (const f of fs.readdirSync('src/engines/render/runtime/environments'))
      for (const m of src(path.join('src/engines/render/runtime/environments', f)).matchAll(/ctx\.targets\.set\('([^']+)'/g)) envNames.add(m[1]);
    expect([...envNames].sort()).toEqual(
      Object.values(ENV_TARGETS)
        .flatMap((t) => Object.keys(t))
        .sort(),
    );
    const castParts = [...src('src/engines/character/runtime/character.ts').matchAll(/ctx\.targets\.set\(`\$\{id\}((?:\.\w+)?)`/g)].map((m) => m[1].slice(1));
    castParts.push(...[...src('src/engines/character/runtime/character.ts').matchAll(/ctx\.targets\.set\(id,/g)].map(() => ''));
    expect(castParts.sort()).toEqual([...CAST_TARGET_PARTS].sort());
    const props = src('src/engines/render/runtime/props.ts');
    const unit7 = [...props.matchAll(/ctx\.targets\.set\(`\$\{id\}((?:\.\w+)?)`/g)].map((m) => m[1].slice(1));
    expect(unit7.sort()).toEqual(Object.keys(PROP_TARGETS.unit7).sort());
    expect(props.match(/ctx\.targets\.set\(p\.id,/g)).toHaveLength(1); // the teleprinter note
    expect(Object.keys(PROP_TARGETS).sort()).toEqual(['teleprinter-note', 'unit7']);
  });
});
