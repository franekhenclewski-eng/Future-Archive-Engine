import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli/args.js';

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
});
