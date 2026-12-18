import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs, wholeNumberOption } from '../src/cli/args.js';

describe('fae argument parsing', () => {
  it('keeps option values out of the positional arguments (regression: `stills <id> S04:1.5 --quality draft`)', () => {
    const a = parseArgs(['stills', 'archive-001', 'S04:1.5', '--quality', 'draft']);
    expect(a.positional).toEqual(['archive-001', 'S04:1.5']);
    expect(a.options.get('quality')).toBe('draft');
  });
  it('supports --name=value, boolean flags and multi-word values', () => {
    const a = parseArgs(['new', 'x', '--topic', 'A dead station', '--force=S01,S02', '--overwrite', '--title=The Reply']);
    expect(a.positional).toEqual(['x']);
    expect(a.options.get('topic')).toBe('A dead station');
    expect(a.options.get('force')).toBe('S01,S02');
    expect(a.options.get('title')).toBe('The Reply');
    expect(a.flags.has('overwrite')).toBe(true);
  });
  it('rejects a value option without a value', () => {
    expect(() => parseArgs(['produce', 'x', '--quality'])).toThrow(/needs a value/);
  });

  // Regression (Graphify review of pull request 1): `baseline --frames abc` ran with NaN frames: no steady-state frame
  // was timed and baseline.json recorded `null` frames per shot, with no error.
  it('takes a whole number for a numeric option and refuses any other value', () => {
    expect(wholeNumberOption('--frames', undefined, 3)).toBe(3);
    expect(wholeNumberOption('--frames', '5', 3)).toBe(5);
    expect(wholeNumberOption('--frames', '0', 3)).toBe(0);
    for (const bad of ['abc', '2.5', '', ' ', '3x', 'NaN', 'Infinity']) expect(() => wholeNumberOption('--frames', bad, 3), bad).toThrow(`option --frames needs a whole number, not "${bad}"`);
  });

  it('the baseline tool refuses a --frames that is not a whole number, before it reads the project', () => {
    // a project that does not exist: the old code went on to it with NaN frames (and failed on the missing file)
    const repo = path.join(import.meta.dirname, '..');
    const r = spawnSync(path.join(repo, 'node_modules', '.bin', 'tsx'), [path.join(repo, 'src', 'cli', 'baseline.ts'), 'no-such-project', '--frames', 'abc'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('option --frames needs a whole number, not "abc"');
    expect(r.stderr).not.toContain('no-such-project');
  });
});
