/**
 * Nobody stands in the furniture: over every committed production, no planned
 * foot and no leg of a character goes through something drawn, set or props (tests/helpers/cast-in-set.ts), and no two
 * characters are in each other's way.
 *
 * Regression: the guard of testbed-hybrid-control S01 stood in the star of an operator's stool, and the operators of its
 * S03 and of testbed-production-film stood with their thighs 7 cm in the desk top. With him seated, the researcher of
 * testbed-production-film S04 read her tablet 3 mm from his arm. Once ARCHIVE 001 to 003 were drawn by locomotion 2: the second
 * operator of 002 and 003 S03 stood in a stool, the lead of 003 S05 in the corner of a desk, the two of 001 S03 walked
 * through the leaf of the laboratory's door and one of 003 S01 through the wall beside the control room's. The validator's own warning
 * (src/engines/story/furniture.ts) reads the outlines of the floor table, so it knows feet and the set only; this test
 * looks at what is drawn.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type CharacterPlacement, type ProductionSpec } from '../src/core/schema.js';
import { locomotionModeFor } from '../src/core/locomotion-pin.js';
import { objectsIn, resolveAnchor } from '../src/engines/render/index.js';
import { composeStory, STRUCTURES, WORLDS } from '../src/engines/story/index.js';
import { furnitureIssues } from '../src/engines/story/furniture.js';
import { castInSet } from './helpers/cast-in-set.js';
import { drawnSet } from './helpers/drawn-sets.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const committed = ['projects', 'testbeds'].flatMap((dir) =>
  fs
    .readdirSync(path.join(ROOT, dir))
    .map((id) => path.join(ROOT, dir, id, 'project.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')))),
);
const specs = committed.filter((spec) => locomotionModeFor(spec.id) === 'plan');
/** Two suits closer than this look as if they touch (m). */
const APART = 0.05;
/**
 * Two shots of the protected films are staged closer, and their specs stay as they were approved: the second operator holds his tablet where
 * the first one bends his elbow. The first sweeps through it while he reaches for the desk in the first 0.4 s (ACTION_BLEND); in 003 the board
 * stays 13 mm in his sleeve, as with the earlier locomotion (12 to 13 mm). The value: until when one reaches into the other (s).
 */
const STAGED = new Map([
  ['archive-002-the-unsent-reply S03', 0.4],
  ['archive-003-the-third-signature S03', Infinity],
]);

describe('the cast stands clear of the set', () => {
  it('looks at every committed production', () => {
    expect(specs.length).toBeGreaterThan(8);
  });

  it.each(specs.flatMap((spec) => spec.shots.flatMap((shot, i) => (shot.characters.length ? [[spec.id, shot.id, spec, i] as const] : []))))(
    '%s %s: no foot and no leg in anything drawn, nobody in another',
    async (id, shot, spec, index) => {
      const { hits, looks, gap, touching } = await castInSet(spec, index);
      expect(looks).toBeGreaterThan(0);
      expect(hits).toEqual([]);
      const staged = STAGED.get(`${id} ${shot}`);
      if (staged === undefined) expect(gap).toBeGreaterThan(APART);
      else {
        // (a shot that no longer needs its entry has to lose it)
        expect(touching).not.toEqual([]);
        expect(touching.filter((t) => t > staged)).toEqual([]);
      }
    },
    120_000,
  );

  it.each(specs.map((spec) => [spec.id, spec] as const))(
    '%s: the validator has no foot in the furniture',
    (_id, spec) => {
      expect(furnitureIssues(spec)).toEqual([]);
    },
    120_000,
  );
});

describe('the validator names the furniture a foot stands in', () => {
  /** testbed-hybrid-control with the guard of shot `index` somewhere else */
  const guardAt = (at: [number, number, number], index = 0) => {
    const file = path.join(ROOT, 'testbeds', 'testbed-hybrid-control', 'project.json');
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
    spec.shots[index].characters[1].at = at;
    return spec;
  };
  const stoolsOf = (spec: ProductionSpec, index: number) =>
    objectsIn('control-center', spec.shots[index].characters, (ref) => resolveAnchor('control-center', ref)).flatMap((o) =>
      o.name === 'stool' && 'disc' in o.shape ? [o.shape.disc.slice(0, 2)] : [],
    );

  it('warns about someone in the star of a stool that another one sits on, and in the end of a desk', () => {
    expect(furnitureIssues(guardAt([0.95, 0, -3.9], 2))).toEqual([
      expect.objectContaining({ severity: 'warning', shot: 'S03', message: expect.stringMatching(/^character security has a foot in the stool of the set at \(0\.\d\d, -\d\.\d\d\), 0\.0s$/) }),
    ]);
    expect(furnitureIssues(guardAt([1.55, 0, -4.5]))).toEqual([
      expect.objectContaining({ severity: 'warning', shot: 'S01', message: expect.stringMatching(/^character security has a foot in the desk of the set at \(1\.\d\d, -4\.\d\d\), 0\.0s$/) }),
    ]);
  });

  // the second operator of ARCHIVE 002 and 003 S03 stands there; the guard of testbed-hybrid-control S01 did
  it('a stool that nobody sits on has been pushed aside for who stands in its place, in the table and in the picture', async () => {
    const spec = guardAt([0.8, 0, -4.15]);
    expect(furnitureIssues(spec)).toEqual([]);
    const seated = stoolsOf(guardAt([1.75, 0, -4.2], 2), 2);
    expect(seated).toContainEqual([0.8, -4.15]); // the operator of S03 sits on it
    const moved = stoolsOf(spec, 0);
    expect(moved.filter((at) => !seated.some((s) => s.join() === at.join()))).toEqual([[expect.closeTo(1.45, 6), -4.15]]);
    const drawn = await drawnSet('control-center', 7001, { characters: spec.shots[0].characters });
    const seat = (x: number, z: number) => drawn.hits(x, z, 1).some((h) => h.y > 0.6 && h.y < 0.7);
    expect([seat(0.8, -4.15), seat(1.45, -4.15), seat(-0.8, -4.15)]).toEqual([false, true, true]);
  });

  it('is silent for a production that is pinned to legacy locomotion, and for a shot that is refused already', () => {
    const spec = guardAt([1.55, 0, -4.5]);
    expect(furnitureIssues(spec, { pins: [spec.id] })).toEqual([]);
    expect(furnitureIssues(spec, { skip: new Set(['S01']) })).toEqual([]);
  });
});

describe('the entrance of the control room', () => {
  it('is where people come through the south wall, on the top tier, and stands open for them', async () => {
    /** what is in the way of a body 0.3 to 1.9 m over the top tier, on the line through the door */
    const inTheWay = async (characters: CharacterPlacement[]) => {
      const drawn = await drawnSet('control-center', 7001, { characters });
      return [1.5, 2, 2.5].flatMap((x) => [1, 1.5, 2.6].map((y) => drawn.between([x, y, 5], [x, y, 9.5]))).filter((m) => m !== null);
    };
    const enters = [{ cast: 'a', at: [2, 0.7, 6.6], rotationY: Math.PI, holding: 'none', actions: [{ clip: 'walk', start: 0, path: [[2, 0.7, 3.4]] }] }] as unknown as CharacterPlacement[];
    expect(await inTheWay(enters)).toEqual([]);
    expect(await inTheWay([])).toHaveLength(9); // closed
  });
});

/**
 * The guard of testbed-hybrid-control stood where the story generator puts a second operator, and the generator also set
 * a lead in a desk row of the control room, one in a biotech bench, and walked two through the leaf of the laboratory's door.
 */
describe('the story generator stages nobody in the furniture', () => {
  it.each(Object.values(WORLDS).map((world) => [world.id, world] as const))(
    '%s, every structure',
    (_id, world) => {
      const issues = Object.values(STRUCTURES).flatMap((structure) => {
        const { spec } = composeStory({ id: 'testbed-gen', archiveNumber: 1, topic: 'a signal', structure, world, seed: 42 });
        return furnitureIssues(spec).map((i) => `${structure.id} ${i.shot}: ${i.message}`);
      });
      expect(issues).toEqual([]);
    },
    180_000,
  );
});
