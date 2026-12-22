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

describe('legacyHeadingAt is the heading the legacy runtime draws', () => {
  it('archive-001 S06 (walk into a stare at the core, and a look): every frame', async () => {
    const { buildShot } = await import('./helpers/character-harness.js');
    const { characters } = await import('../src/engines/character/characters.js');
    const { legacyHeadingAt } = await import('../src/engines/character/locomotion.js');
    const spec = JSON.parse(fs.readFileSync(new URL('../projects/archive-001-the-last-signal/project.json', import.meta.url), 'utf8')) as import('../src/core/schema.js').ProductionSpec;
    const shot = spec.shots.find((s) => s.id === 'S06')!;
    const targets: Record<string, [number, number, number]> = { '@unit7.core': [0, 1.5, -2.6] };
    const chars = shot.characters.map((c) => ({ character: characters[spec.cast.find((m) => m.id === c.cast)!.character], placement: c }));
    const { rigs, step } = buildShot(chars, { envId: shot.environment.template, locomotion: 'legacy', fps: spec.format.fps, targets });
    let worst = 0;
    for (let f = 0; f <= Math.round(shot.duration * spec.format.fps); f++) {
      const t = f / spec.format.fps;
      step(t);
      chars.forEach((c, i) => {
        const h = legacyHeadingAt(shot.environment.template, Object.assign({ holding: 'none', rotationY: 0 }, c.placement) as never, t, c.character.gait, (ref) => targets[String(ref)]);
        const d = Math.atan2(Math.sin(rigs[i].root.rotation.y - h), Math.cos(rigs[i].root.rotation.y - h));
        worst = Math.max(worst, Math.abs(d));
      });
    }
    expect(worst).toBeLessThan(1e-9);
  });
});
