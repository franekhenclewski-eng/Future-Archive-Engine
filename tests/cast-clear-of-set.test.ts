/**
 * Nobody stands in the furniture: over every committed production that is not pinned to legacy locomotion, no planned
 * foot and no leg of a character goes through something drawn, set or props (tests/helpers/cast-in-set.ts), and no two
 * characters are in each other's way.
 *
 * Regression: the guard of testbed-hybrid-control S01 stood in the star of an operator's stool, and the operators of its
 * S03 and of testbed-production-film stood with their thighs 7 cm in the desk top. With him seated, the researcher of
 * testbed-production-film S04 read her tablet 3 mm from his arm. The validator's own warning
 * (src/engines/story/furniture.ts) reads the outlines of the floor table, so it knows feet and the set only; this test
 * looks at what is drawn.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { locomotionModeFor } from '../src/core/locomotion-pin.js';
import { composeStory, STRUCTURES, WORLDS } from '../src/engines/story/index.js';
import { furnitureIssues } from '../src/engines/story/furniture.js';
import { castInSet } from './helpers/cast-in-set.js';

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

describe('the cast stands clear of the set', () => {
  it('looks at every committed production that is not pinned', () => {
    expect(specs.length).toBeGreaterThan(8);
  });

  it.each(specs.flatMap((spec) => spec.shots.flatMap((shot, i) => (shot.characters.length ? [[spec.id, shot.id, spec, i] as const] : []))))(
    '%s %s: no foot and no leg in anything drawn, nobody in another',
    async (_id, _shot, spec, index) => {
      const { hits, looks, gap } = await castInSet(spec, index);
      expect(looks).toBeGreaterThan(0);
      expect(hits).toEqual([]);
      expect(gap).toBeGreaterThan(APART);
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
  const guardAt = (at: [number, number, number]) => {
    const file = path.join(ROOT, 'testbeds', 'testbed-hybrid-control', 'project.json');
    const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
    spec.shots[0].characters[1].at = at;
    return spec;
  };

  it('warns about the guard where it stood, in the star of the stool', () => {
    expect(furnitureIssues(guardAt([0.8, 0, -4.15]))).toEqual([
      expect.objectContaining({ severity: 'warning', shot: 'S01', message: expect.stringMatching(/^character security has a foot in the stool of the set at \(0\.\d\d, -4\.\d\d\), 0\.0s$/) }),
    ]);
  });

  it('is silent for a production that is pinned to legacy locomotion, and for a shot that is refused already', () => {
    const spec = guardAt([0.8, 0, -4.15]);
    expect(furnitureIssues(spec, { pins: [spec.id] })).toEqual([]);
    expect(furnitureIssues(spec, { skip: new Set(['S01']) })).toEqual([]);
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
