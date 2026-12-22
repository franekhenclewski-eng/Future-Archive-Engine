import { describe, expect, it } from 'vitest';
import { parse } from '../src/cli/character-sequence.js';

describe('character-sequence: the command line', () => {
  it('reads the project, the shots and the options in any order', () => {
    expect(parse(['p', 'S01', 'S02'])).toMatchObject({ project: 'p', shots: ['S01', 'S02'], quality: 'draft', seed: 1 });
    expect(parse(['--seed', '7', 'p', '--quality', 'high', 'S01', '--out', '/tmp/x'])).toEqual({ project: 'p', shots: ['S01'], quality: 'high', seed: 7, out: '/tmp/x' });
  });

  it('refuses an option without a value, an unknown one and a repeated one: none falls back to a default', () => {
    expect(() => parse(['p', 'S01', '--quality'])).toThrow(/^--quality needs a value; usage: character-sequence/);
    expect(() => parse(['p', 'S01', '--seed', '--quality', 'draft'])).toThrow(/^--seed needs a value/);
    expect(() => parse(['p', 'S01', '--out', ''])).toThrow(/^--out needs a value/);
    expect(() => parse(['p', 'S01', '--qualty', 'high'])).toThrow(/^unknown option --qualty; usage/);
    expect(() => parse(['p', 'S01', '--quality=high'])).toThrow(/^unknown option --quality=high/);
    expect(() => parse(['p', 'S01', '--seed', '1', '--seed', '2'])).toThrow(/^--seed is given twice/);
    expect(() => parse(['p', 'S01', '--quality', 'bogus'])).toThrow(/^--quality: one of draft, preview, high, final/);
    expect(() => parse(['p', 'S01', '--seed', '1.5'])).toThrow(/whole number/);
    expect(() => parse(['p'])).toThrow(/^usage/);
  });
});
