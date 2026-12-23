/**
 * Which locomotion a payload and a shot key carry (design §2.1, D10): the plan of locomotion 2.0.0, or legacy 1.0.0 for a
 * pinned production. The contact models 2 and 3 are gone; tests/contact-metrics.test.ts tests the measurement of the feet.
 */
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { clone, loadArchive001 } from './helpers.js';
import { pinned } from './helpers/pinned.js';

describe('locomotion in the payload (contact models retired)', () => {
  it('a pinned production gets legacy 1.0.0 without plans; the spec field still parses but no payload carries it', () => {
    const spec = loadArchive001();
    expect(spec.animation).toBeUndefined();
    const s3 = parseProductionSpec({ ...clone(spec), animation: { contact: 3 } });
    expect(() => parseProductionSpec({ ...clone(spec), animation: { contact: 4 } })).toThrow();
    const shot = spec.shots[0];
    const p = pinned(spec.id, () => buildPayload(spec, shot, QUALITY.preview));
    expect(p.locomotion).toEqual({ version: '1.0.0', mode: 'legacy', plans: {} });
    expect('contact' in p).toBe(false);
    expect('contact' in pinned(spec.id, () => buildPayload(s3, s3.shots[0], QUALITY.preview))).toBe(false);
    const k = (x: typeof spec) => pinned(spec.id, () => visualShotKey(x, shot.id, 'r', 'preview'));
    expect(k(s3)).not.toBe(k(spec));
  });

  it('an unpinned production gets one locomotion 2.0.0 plan per character of the shot', () => {
    const spec = loadArchive001();
    const i = spec.shots.findIndex((s) => s.characters.length > 0);
    const p = buildPayload(spec, spec.shots[i], QUALITY.preview);
    expect([p.locomotion.version, p.locomotion.mode]).toEqual(['2.0.0', 'plan']);
    expect(Object.keys(p.locomotion.plans).sort()).toEqual(spec.shots[i].characters.map((c) => c.cast).sort());
  });

  it('keys (design D10): the plan is in the key of an unpinned shot, legacy 1.0.0 in a pinned one; the retired contact model only counts when pinned', () => {
    const legacy = loadArchive001();
    const unpinned = parseProductionSpec({ ...clone(legacy), id: 'archive-copy-unpinned' });
    const i = legacy.shots.findIndex((s) => s.characters.length > 0);
    const k = (x: typeof legacy, idx = i) => pinned(legacy.id, () => visualShotKey(x, x.shots[idx].id, 'r', 'preview'));
    // the same shot, pinned or not: the runtime draws different locomotion, so the keys differ (the id is not in the key)
    expect(k(unpinned)).not.toBe(k(legacy));
    // the plan ignores the retired contact model, so the key does too
    const contact3 = parseProductionSpec({ ...clone(unpinned), animation: { contact: 3 } });
    expect(k(contact3)).toBe(k(unpinned));
    // a shot without characters still carries the (empty) plan entry and changes only with the pin
    const empty = legacy.shots.findIndex((s) => s.characters.length === 0);
    if (empty >= 0) expect(k(unpinned, empty)).not.toBe(k(legacy, empty));
  });
});
