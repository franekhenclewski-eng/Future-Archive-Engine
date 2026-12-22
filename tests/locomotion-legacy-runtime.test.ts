/**
 * Legacy locomotion is byte-exact (design §7.5): the protected productions are pinned to locomotion 1.0.0
 * (src/core/locomotion-pin.ts), so the runtime controller must draw them exactly as at the Part VI head 14056d1.
 * The fixture was recorded at 14056d1 by tests/helpers/legacy-locomotion-cases.ts (procedural rig, contact model 1,
 * sequential evaluation, every 3rd frame plus the walk start and arrival frames); any behaviour change on the legacy
 * path changes a hash.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LEGACY_CASES, recordLegacyCase, type LegacyRecord } from './helpers/legacy-locomotion-cases.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/locomotion/legacy-14056d1.json', import.meta.url), 'utf8')) as { recordedAt: string; cases: LegacyRecord[] };

describe('legacy locomotion (pinned productions) is byte-exact against 14056d1', () => {
  it('the fixture covers the four cases', () => {
    expect(fixture.recordedAt).toBe('14056d1');
    expect(fixture.cases.map((c) => `${c.project} ${c.shot}`)).toEqual(LEGACY_CASES.map((c) => `${c.project} ${c.shot}`));
  });
  for (const c of LEGACY_CASES)
    it(`${c.project} ${c.shot}`, () => {
      const want = fixture.cases.find((x) => x.project === c.project && x.shot === c.shot)!;
      const got = recordLegacyCase(c.project, c.shot);
      expect(got.frames).toEqual(want.frames);
      const first = got.hashes.findIndex((h, i) => h !== want.hashes[i]);
      if (first >= 0) {
        const kept = want.full.find((f) => f.frame === got.frames[first]);
        const diag = kept ? `; recorded state of frame ${kept.frame}: ${JSON.stringify(kept.state).slice(0, 400)}` : '';
        expect.fail(`frame ${got.frames[first]} differs from the 14056d1 record${diag}`);
      }
      expect(got.full).toEqual(want.full);
    });
});
