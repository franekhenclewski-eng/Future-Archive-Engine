/** Local ground height (story/ground.ts, render/library/floors.ts). */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { groundIssues } from '../src/engines/story/ground.js';
import { floorAt } from '../src/engines/render/library/floors.js';
import { CONTROL_TIERS } from '../src/engines/render/library/floors.js';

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
    expect(floorAt('observatory', 0, 2.5).range).toEqual([0, 0.6]);
    expect(floorAt('research-platform', 13, 0).y).toBeNull(); // off the deck
    expect(floorAt('array-exterior', 40, -40)).toMatchObject({ y: 0, range: [0, 0] }); // no area: unbounded
    expect(floorAt('a set without floor data', 40, -40)).toMatchObject({ y: 0, surface: 'floor', range: [0, 0] });
  });

  it('has the raised ground the pictures show, and no floor where there is none (H4, LX-20)', () => {
    expect(floorAt('service-corridor', 0, -9)).toMatchObject({ y: 0.031, surface: 'grating' });
    expect(floorAt('array-exterior', 1, 10)).toMatchObject({ y: 0.01, surface: 'road' });
    expect(floorAt('array-exterior', 0, 24)).toMatchObject({ y: 0.015, surface: 'road line' });
    expect(floorAt('array-exterior', 0, 26)).toMatchObject({ y: 0.01, surface: 'road' }); // between two dashes
    expect(floorAt('research-platform', 0, -6.5)).toMatchObject({ y: 0.003, surface: 'painted line' });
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

  it('refuses a walk down the stairs (no stair gait, locomotion 2.0.0) and one through a tier edge; standing on a step is fine', () => {
    // down the east aisle steps from tier B (+0.35, edge at z = −3.4) to the floor (foot of the steps z = −4.0): accepted
    // before locomotion 2.0.0 (RC-15), refused now, since no locomotion keeps the feet on the treads
    const down = groundIssues(
      withOperator(
        [7.2, 0.35, -3.0],
        [
          [7.2, 0.35, -3.4],
          [7.2, 0, -4.0],
          [7.2, 0, -4.6],
        ],
      ),
    );
    expect(down.length).toBeGreaterThan(0);
    for (const i of down) expect(i.message).toMatch(/^character operator (walks through a level change: )?crosses the steps to \+0\.35 at .*: stairs and slopes are not walkable/);
    // placed on a step, not walking: the step's height range holds it, as before
    expect(groundIssues(withOperator([7.2, 0.2, -3.7]))).toEqual([]);
    // the same walk interpolating the height over the whole distance sinks into the tier before the edge
    expect(groundIssues(withOperator([7.2, 0.35, -3.0], [[7.2, 0, -4.2]]))[0].message).toMatch(/walks through a level change: .*inside the tier B/);
    // straight off the tier edge in the middle of the room
    const off = groundIssues(withOperator([0, 0.35, -3.0], [[0, 0, -4.2]]));
    expect(off.some((i) => /walks through a level change/.test(i.message))).toBe(true);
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

  it('a production pinned to legacy locomotion validates as when it was made: stairs and @ points are rules of locomotion 2.0.0 (F10)', () => {
    /** ARCHIVE 003 S01 with its first character led down the control centre's east aisle steps, under another id or its own */
    const s01 = (id: string, edit: (c: any) => void) => {
      const raw = JSON.parse(fs.readFileSync('projects/archive-003-the-third-signature/project.json', 'utf8'));
      raw.id = id;
      const shot = raw.shots.find((s: any) => s.id === 'S01');
      expect(shot.environment.template).toBe('control-center');
      edit(shot.characters[0]);
      return groundIssues(parseProductionSpec(raw)).filter((i) => i.shot === 'S01');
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
    const plan = s01('a-new-film', stairs);
    expect(plan.length).toBeGreaterThan(0);
    for (const i of plan) expect(i.message).toMatch(/stairs and slopes are not walkable/);
    // the rules both share stay for a pinned production
    expect(s01('archive-003-the-third-signature', (c) => ((c.at = [0, 0, 1.85]), (c.actions = [])))[0].message).toMatch(/0\.70 m inside the tier C/);
  });

  it('checks a character placed at a fixed @ point, except in a pinned production (F10)', () => {
    const placed = (id: string) => {
      const raw = suite();
      raw.id = id;
      raw.shots[1].props = [...(raw.shots[1].props ?? []), { id: 'note9', asset: 'teleprinter-note', at: [0, 0, 1.85] }];
      Object.assign(raw.shots[1].characters[0], { at: '@note9', actions: [] });
      return groundIssues(parseProductionSpec(raw));
    };
    expect(placed('a-new-film')[0].message).toMatch(/0\.70 m inside the tier C/);
    expect(placed('archive-001-the-last-signal')).toEqual([]);
  });
});
