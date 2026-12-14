// The verification tooling (docs/TESTING.md): the quick test tier (tests/tiers.json, vitest.config.ts) and the pure
// logic of `npm run verify` (scripts/lib/verify-steps.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { testTierExclude, tierProblems } from '../scripts/lib/verify-steps.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const tracked = () => execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const tiers = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/tiers.json'), 'utf8')) as { heavy: Record<string, string> };

describe('quick test tier (tests/tiers.json)', () => {
  it('every heavy file is a tracked tests/*.test.ts file with a reason', () => {
    expect(Object.keys(tiers.heavy).length).toBeGreaterThan(0);
    expect(tierProblems(tiers, tracked())).toEqual([]);
  });

  it('the guard catches a renamed file, a non-test path, a missing reason and a malformed file (negative controls)', () => {
    const files = ['tests/a.test.ts', 'src/x.ts'];
    expect(tierProblems({ heavy: { 'tests/a.test.ts': 'slow', 'tests/renamed.test.ts': 'slow', 'src/x.ts': 'slow', 'tests/b.test.ts': ' ' } }, [...files, 'tests/b.test.ts'])).toEqual([
      'tests/renamed.test.ts: not a tracked file (renamed or deleted? update tests/tiers.json)',
      'src/x.ts: not a tests/*.test.ts path',
      'tests/b.test.ts: needs a reason',
    ]);
    expect(tierProblems({ heavy: ['tests/a.test.ts'] }, files)).toEqual(['tests/tiers.json needs a "heavy" object (file → reason)']);
    expect(tierProblems(null, files)).toHaveLength(1);
  });

  it('only FAE_TEST_TIER=quick excludes anything; an unknown tier is an error', () => {
    expect(testTierExclude(undefined, tiers)).toEqual([]);
    expect(testTierExclude('', tiers)).toEqual([]);
    expect(testTierExclude('full', tiers)).toEqual([]);
    expect(testTierExclude('quick', tiers)).toEqual(Object.keys(tiers.heavy));
    expect(() => testTierExclude('Quick', tiers)).toThrow(/FAE_TEST_TIER/);
  });

  it('vitest lists every file in the full tier and exactly the heavy files fewer in the quick tier', () => {
    const list = (tier: string) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, FAE_TEST_TIER: tier },
      });
      return { status: r.status, files: r.stdout.split('\n').filter((l) => l.endsWith('.test.ts')) };
    };
    const full = list('full');
    const quick = list('quick');
    expect(full.status).toBe(0);
    expect(quick.status).toBe(0);
    expect(tracked().filter((f) => /^tests\/.+\.test\.ts$/.test(f) && !full.files.includes(f))).toEqual([]);
    expect(full.files.filter((f) => !quick.files.includes(f)).sort()).toEqual(Object.keys(tiers.heavy).sort());
    expect(list('typo').status).not.toBe(0);
  });
});
