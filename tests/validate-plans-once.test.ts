/**
 * One validation plans each shot once. The locomotion rules and the furniture warning read the same plan; the furniture
 * warning planned every shot a second time when it came in, a third more time for every generated story (the generator
 * validates each candidate).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const planned = vi.hoisted(() => [] as number[]);
vi.mock('../src/engines/character/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/engines/character/index.js')>();
  return {
    ...real,
    planShot: (...args: Parameters<typeof real.planShot>) => {
      planned.push(args[1]);
      return real.planShot(...args);
    },
  };
});

import { parseProductionSpec } from '../src/core/schema.js';
import { validateSpec } from '../src/engines/story/index.js';

it('validateSpec plans every shot with a character once, and still names the stool the guard stands in', () => {
  const file = path.resolve(import.meta.dirname, '..', 'testbeds', 'testbed-hybrid-control', 'project.json');
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
  // the operator of S03 sits on this stool, so it does not give way to the guard (objectsIn)
  spec.shots[2].characters[1].at = [0.8, 0, -4.15];
  const issues = validateSpec(spec);
  expect(issues.filter((i) => / has a foot in the stool of the set at /.test(i.message)).map((i) => i.shot)).toEqual(['S03']);
  expect(planned).toEqual(spec.shots.flatMap((shot, i) => (shot.characters.length ? [i] : [])));
});
