/**
 * The locomotion pin (src/core/locomotion-pin.ts): the protected productions keep legacy locomotion 1.0.0, every other
 * production plans its locomotion (2.0.0). The pin is the only switch: no environment variable or config key selects
 * legacy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS, LOCOMOTION_LEGACY_VERSION, LOCOMOTION_PLAN_VERSION, locomotionLabel, locomotionModeFor, locomotionVersionFor } from '../src/core/locomotion-pin.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { planShot } from '../src/engines/character/index.js';
import { LEGACY_LOCOMOTION_VERSION, LOCOMOTION_VERSION } from '../src/engines/character/gait/index.js';

const load = (dir: string) => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')));

describe('locomotion pin', () => {
  it('pins exactly the protected productions, with the versions of the plan module', () => {
    expect([...LEGACY_LOCOMOTION_PRODUCTIONS]).toEqual([...PROTECTED_PRODUCTIONS]);
    expect([LOCOMOTION_PLAN_VERSION, LOCOMOTION_LEGACY_VERSION]).toEqual([LOCOMOTION_VERSION, LEGACY_LOCOMOTION_VERSION]);
    expect([LOCOMOTION_PLAN_VERSION, LOCOMOTION_LEGACY_VERSION]).toEqual(['2.0.0', '1.0.0']);
  });

  it('a pinned production is legacy 1.0.0, any other is the plan 2.0.0; an explicit pin list replaces the default', () => {
    for (const id of PROTECTED_PRODUCTIONS) expect([locomotionVersionFor(id), locomotionModeFor(id)]).toEqual(['1.0.0', 'legacy']);
    expect([locomotionVersionFor('testbed-production-film'), locomotionModeFor('testbed-production-film')]).toEqual(['2.0.0', 'plan']);
    expect(locomotionModeFor('archive-001-the-last-signal', [])).toBe('plan');
    expect(locomotionModeFor('my-film', ['my-film'])).toBe('legacy');
    expect([locomotionLabel('testbed-production-film'), locomotionLabel('archive-001-the-last-signal')]).toEqual(['locomotion 2.0.0 (plan)', 'legacy 1.0.0 (pinned)']);
  });

  it('planShot returns no plans for a pinned production and one plan per character otherwise', () => {
    const archive = load('projects/archive-001-the-last-signal');
    const s06 = archive.shots.findIndex((s) => s.id === 'S06');
    expect(planShot(archive, s06)).toEqual({ version: '1.0.0', mode: 'legacy', plans: {}, unresolved: [] });
    const unpinned = planShot(archive, s06, { pins: [] });
    expect([unpinned.version, unpinned.mode]).toEqual(['2.0.0', 'plan']);
    expect(Object.keys(unpinned.plans).sort()).toEqual(archive.shots[s06].characters.map((c) => c.cast).sort());
    for (const p of Object.values(unpinned.plans)) expect(p.version).toBe('2.0.0');
  });

  it('nothing outside the pin module chooses legacy locomotion by environment or config', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(ts|mts|py)$/.test(e.name) && /FAE_[A-Z_]*LOCOMOTION|FAE_[A-Z_]*LEGACY_LOCO/.test(fs.readFileSync(f, 'utf8'))) offenders.push(f);
      }
    };
    walk('src');
    expect(offenders).toEqual([]);
  });
});
