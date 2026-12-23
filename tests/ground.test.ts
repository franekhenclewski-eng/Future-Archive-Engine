/** Local ground height (story/ground.ts, render/library/floors.ts). */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { groundIssues } from '../src/engines/story/ground.js';
import { locomotionIssues } from '../src/engines/story/locomotion.js';
import { floorAt } from '../src/engines/render/library/floors.js';
import { CONTROL_TIERS } from '../src/engines/render/library/floors.js';
import { pinned } from './helpers/pinned.js';

const suite = () => JSON.parse(fs.readFileSync('testbeds/testbed-reference-suite/project.json', 'utf8'));

/** the reference suite with S02's operator placed at `at` and walking `path` */
function withOperator(at: unknown, path?: unknown[]) {
  const raw = suite();
  const c = raw.shots[1].characters[0];
  c.at = at;
  c.actions = path ? [{ clip: 'walk', start: 0, path }] : [];
  return parseProductionSpec(raw);
}

describe('floor data', () => {
  it('has the control centre tiers, the observatory platform and its steps', () => {
    expect(floorAt('control-center', 0, -6)).toMatchObject({ y: 0, surface: 'floor' });
    expect(floorAt('control-center', 0, -3)).toMatchObject({ y: 0.35, surface: 'tier B' });
    expect(floorAt('control-center', 0, 1.85)).toMatchObject({ y: 0.7, surface: 'tier C' });
    expect(floorAt('control-center', 0, 7).y).toBeNull(); // behind the south wall, not at the door
    expect(floorAt('control-center', 2, 7)).toMatchObject({ y: 0.7, surface: 'entrance landing' });
    expect(floorAt('observatory', 1.5, 0)).toMatchObject({ y: 0.6, surface: 'observing platform' });
    // every tread has its own height, and nothing between two of them is accepted; its steps are 1 m wide and go along z
    const steps = (z: number) => ({ at: [0, expect.closeTo(z, 9)], width: 1, heading: 0 });
    expect([2.9, 2.65, 2.35, 2.05].map((z) => floorAt('observatory', 0, z))).toEqual([
      { y: 0, surface: 'floor', range: [0, 0] },
      { y: 0.2, surface: 'platform steps, tread 1', range: [0.2, 0.2], flight: [0, 0.6], steps: steps(2.65) },
      { y: 0.4, surface: 'platform steps, tread 2', range: [0.4, 0.4], flight: [0, 0.6], steps: steps(2.35) },
      { y: 0.6, surface: 'platform steps, tread 3', range: [0.6, 0.6], flight: [0, 0.6], steps: steps(2.05) },
    ]);
    expect(floorAt('control-center', 7.2, -3.8)).toMatchObject({ surface: 'steps to +0.35, tread 1' });
    expect(floorAt('control-center', 7.2, -3.8).y).toBeCloseTo(0.175, 9);
    expect(floorAt('research-platform', 13, 0).y).toBeNull(); // off the deck
    expect(floorAt('array-exterior', 40, -40)).toMatchObject({ y: 0, range: [0, 0] }); // no area: unbounded
    expect(floorAt('a set without floor data', 40, -40)).toMatchObject({ y: 0, surface: 'floor', range: [0, 0] });
  });

  it('has paint, roads and gratings level with the floor, and no floor where there is none (H4, LX-20)', () => {
    expect(floorAt('service-corridor', 0, -9)).toMatchObject({ y: 0, surface: 'grating', range: [0, 0] });
    expect(floorAt('array-exterior', 1, 10)).toMatchObject({ y: 0, range: [0, 0] }); // the road
    expect(floorAt('array-exterior', 0, 24)).toMatchObject({ y: 0, range: [0, 0] }); // its centre line
    expect(floorAt('research-platform', 0, -6.5)).toMatchObject({ y: 0, range: [0, 0] }); // a painted line of the deck
    // the dunes around the station pad differ per film seed: no height is claimed there
    expect(floorAt('station-exterior', 0, -8).y).toBe(0);
    expect(floorAt('station-exterior', 0, 0).y).toBeNull();
    // the observing platform is a ring around the telescope pier
    expect(floorAt('observatory', 0, 0).y).toBeNull();
    expect(floorAt('observatory', 1.1, 0).y).toBeNull();
    expect(floorAt('observatory', 1.3, 0).y).toBe(0.6);
  });

  it('is the data the control centre builder draws its tiers from', async () => {
    const control = await import('../src/engines/render/runtime/environments/control.js').catch(() => null);
    // the builder needs a browser-side context to run; its tier table must at least be the shared one
    if (control) expect(control.CONTROL_TIERS).toBe(CONTROL_TIERS);
  });
});

describe('ground validation', () => {
  it('passes the restaged reference suite S02 (operator on tier C)', () => {
    expect(groundIssues(parseProductionSpec(suite()))).toEqual([]);
  });

  it('catches a character inside a raised tier (regression: reference suite S02 first put the operator at y = 0)', () => {
    const issues = groundIssues(withOperator([0, 0, 1.85]));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'error', shot: 'S02' });
    expect(issues[0].message).toMatch(/0\.70 m inside the tier C/);
  });

  it('catches a floating character and one outside the set', () => {
    expect(groundIssues(withOperator([0, 0.7, -6]))[0].message).toMatch(/floats 0\.70 m above the floor/);
    expect(groundIssues(withOperator([0, 0.7, 9]))[0].message).toMatch(/outside the set/);
  });

  it('accepts a walk down the stairs, from level to level; what the steps do to it is the plan’s to say', () => {
    // down the east aisle steps from tier B (+0.35, edge at z = −3.4) to the floor (foot of the steps z = −3.94). Refused
    // while no locomotion kept the feet on the treads (locomotion 2.0.0 before it had a gait for steps)
    expect(groundIssues(withOperator([7.2, 0.35, -2.4], [[7.2, 0, -5]]))).toEqual([]);
    expect(groundIssues(withOperator([7.2, 0, -5], [[7.2, 0.35, -2.4]]))).toEqual([]);
    // a point of the way is a place like any other: one in the air over a tread is not
    expect(
      groundIssues(
        withOperator(
          [7.2, 0.35, -2.4],
          [
            [7.2, 0.3, -3.8],
            [7.2, 0, -5],
          ],
        ),
      )[0].message,
    ).toMatch(/floats 0\.13 m above the steps to \+0\.35, tread 1/);
    // placed on a step, not walking: at the height of its tread
    expect(groundIssues(withOperator([7.2, 0.175, -3.8]))).toEqual([]);
    // straight off the tier edge in the middle of the room: 350 mm are not a step, which the plan says
    const off = withOperator([0, 0.35, -2.4], [[0, 0, -5]]);
    expect(groundIssues(off)).toEqual([]);
    expect(
      locomotionIssues(off)
        .filter((i) => i.shot === 'S02' && i.severity === 'error')
        .map((i) => i.message),
    ).toContain('operator: walk at 0s has a riser of 350 mm in its way (a step is at most 200 mm)');
  });

  it('refuses a walk through a place without a floor', () => {
    // through the telescope pier of the observatory, from one side of the platform to the other
    const raw = suite();
    const c = raw.shots[1].characters[0];
    raw.shots[1].environment = { template: 'observatory', params: {} };
    Object.assign(c, { at: [-1.7, 0.6, 0], actions: [{ clip: 'walk', start: 0, path: [[1.7, 0.6, 0]] }] });
    expect(groundIssues(parseProductionSpec(raw)).find((i) => i.shot === 'S02')?.message).toMatch(/^character operator walks outside the set's floor at \(-1\.\d\d, 0\.00\)$/);
  });

  it('accepts walks that stay on one level', () => {
    expect(
      groundIssues(
        withOperator(
          [-4, 0.7, 2],
          [
            [3, 0.7, 2],
            [3, 0.7, 4.5],
          ],
        ),
      ),
    ).toEqual([]);
  });

  it('accepts entrances through a door from off screen', () => {
    expect(groundIssues(withOperator([2, 0.7, 8], [[2, 0.7, 3.4]]))).toEqual([]);
  });

  it('a production pinned to legacy locomotion validates as when it was made: it walks through the interpolated heights of a flight (F10)', () => {
    /** ARCHIVE 003 S01 with its first character led down the control centre's east aisle steps, under another id or its own */
    const s01 = (id: string, edit: (c: any) => void) => {
      const raw = JSON.parse(fs.readFileSync('projects/archive-003-the-third-signature/project.json', 'utf8'));
      raw.id = id;
      const shot = raw.shots.find((s: any) => s.id === 'S01');
      expect(shot.environment.template).toBe('control-center');
      edit(shot.characters[0]);
      return pinned('archive-003-the-third-signature', () => groundIssues(parseProductionSpec(raw))).filter((i) => i.shot === 'S01');
    };
    const stairs = (c: any) => {
      c.at = [7.2, 0.35, -3.0];
      c.actions = [
        {
          clip: 'walk',
          start: 0,
          path: [
            [7.2, 0.35, -3.4],
            [7.2, 0, -4.0],
            [7.2, 0, -4.6],
          ],
        },
      ];
    };
    expect(s01('archive-003-the-third-signature', stairs)).toEqual([]);
    // locomotion 2.0.0 stands on the treads themselves: a point between two of them is in the air
    const plan = s01(
      'a-new-film',
      (c) => (
        stairs(c),
        (c.actions[0].path = [
          [7.2, 0.245, -3.8],
          [7.2, 0, -4.6],
        ])
      ),
    );
    expect(plan.map((i) => i.message)).toEqual([expect.stringMatching(/floats 0\.07 m above the steps to \+0\.35, tread 1/)]);
    // the rules both share stay for a pinned production
    expect(s01('archive-003-the-third-signature', (c) => ((c.at = [0, 0, 1.85]), (c.actions = [])))[0].message).toMatch(/0\.70 m inside the tier C/);
  });

  it('checks a character placed at a fixed @ point, except in a pinned production (F10)', () => {
    const placed = (id: string) => {
      const raw = suite();
      raw.id = id;
      raw.shots[1].props = [...(raw.shots[1].props ?? []), { id: 'note9', asset: 'teleprinter-note', at: [0, 0, 1.85] }];
      Object.assign(raw.shots[1].characters[0], { at: '@note9', actions: [] });
      return pinned('archive-001-the-last-signal', () => groundIssues(parseProductionSpec(raw)));
    };
    expect(placed('a-new-film')[0].message).toMatch(/0\.70 m inside the tier C/);
    expect(placed('archive-001-the-last-signal')).toEqual([]);
  });
});
