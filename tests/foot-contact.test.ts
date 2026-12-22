/**
 * Foot contact: the legacy foot-slide measurement (character/foot-contact.ts) and the payload of the locomotion that
 * replaced the contact models (locomotion 2.0.0, design §2.1). The planted-feet IK of contact models 2 and 3
 * (runtime/contact.ts) is gone with them; tests/locomotion-runtime.test.ts measures the plan controller.
 */
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { clone, loadArchive001 } from './helpers.js';
import { measureFootContact, type FootSample } from '../src/engines/character/foot-contact.js';

describe('foot contact: slide measurement', () => {
  /** frames of a foot: flat on the floor (y = 0.08 ankle, 0.02 toe) or lifted, at x */
  const sample = (frame: number, xL: number, liftL = 0, xR = 0): FootSample => ({
    frame,
    root: [0, 0, 0],
    heading: 0,
    L: { ankle: [xL, 0.08 + liftL, 0], toe: [xL, 0.02 + liftL, 0.1] },
    R: { ankle: [xR, 0.08, 0], toe: [xR, 0.02, 0.1] },
  });

  it('measures drift and path length while the foot is flat, not while it is lifted', () => {
    const s = [sample(0, 0), sample(1, 0.01), sample(2, 0.03), sample(3, 0.5, 0.1), sample(4, 0.6), sample(5, 0.6)];
    const [L, R] = measureFootContact(s, 30);
    expect(L.intervals).toBe(2);
    expect(L.contactFrames).toBe(5);
    expect(L.drift).toBeCloseTo(0.03, 9);
    expect(L.slide).toBeCloseTo(0.03, 9); // the swing (0.03 → 0.5 → 0.6) is not contact
    expect(L.speed).toBeCloseTo(0.6, 9); // 0.02 m in one frame at 30 fps
    expect(R).toMatchObject({ drift: 0, slide: 0, intervals: 1, contactFrames: 6 });
  });

  it('uses the contact the animation expects when the runtime publishes it (a foot swung up by the hips still counts)', () => {
    const s = [sample(0, 0), sample(1, 0.03, 0.05), sample(2, 0.06, 0.08)].map((x) => ({ ...x, expect: { L: true, R: false } }));
    const [L, R] = measureFootContact(s, 30);
    expect(L).toMatchObject({ contactFrames: 3, intervals: 1 });
    expect(L.drift).toBeCloseTo(0.06, 9);
    expect(R).toMatchObject({ contactFrames: 0, drift: 0 });
  });

  it('measures heights from the ground point (raised floors) and splits intervals at gaps in the frames', () => {
    const up = (f: FootSample, y: number): FootSample => ({
      ...f,
      root: [0, y, 0],
      L: { ankle: [f.L.ankle[0], f.L.ankle[1] + y, 0], toe: [f.L.toe[0], f.L.toe[1] + y, 0.1] },
      R: { ankle: [0, 0.08 + y, 0], toe: [0, 0.02 + y, 0.1] },
    });
    const s = [up(sample(0, 0), 0.4), up(sample(1, 0.02), 0.4), up(sample(5, 0.5), 0.4), up(sample(6, 0.5), 0.4)];
    const [L] = measureFootContact(s, 30);
    expect(L.intervals).toBe(2);
    expect(L.slide).toBeCloseTo(0.02, 9);
  });
});

describe('foot contact: heights and stability', () => {
  const at = (frame: number, ankleY: number, toeY: number, x = 0, rootY = 0): FootSample => ({
    frame,
    root: [0, rootY, 0],
    heading: 0,
    L: { ankle: [x, ankleY + rootY, 0], toe: [x, toeY + rootY, 0.1] },
    R: { ankle: [0, 0.08 + rootY, 0], toe: [0, 0.02 + rootY, 0.1] },
    expect: { L: true, R: true },
  });

  it('reports the lowest and highest heights during contact (penetration, floating) from the ground point', () => {
    const s = [at(0, 0.08, 0.02), at(1, 0.07, 0.015), at(2, 0.09, 0.02)].map((x) => at(x.frame, x.L.ankle[1], x.L.toe[1], 0, 0.4));
    const [L, R] = measureFootContact(s, 30);
    expect(L.lowAnkle).toBeCloseTo(0.07, 9);
    expect(L.lowToe).toBeCloseTo(0.015, 9);
    expect(L.highAnkle).toBeCloseTo(0.09, 9);
    expect(L.bob).toBeCloseTo(0.02, 9);
    expect(R.bob).toBeCloseTo(0, 9);
  });

  it('jitter is the RMS per-frame step; no contact gives no heights', () => {
    const s = [at(0, 0.08, 0.02, 0), at(1, 0.08, 0.02, 0.003), at(2, 0.08, 0.02, 0), at(3, 0.08, 0.02, 0.004)];
    const [L] = measureFootContact(s, 30);
    expect(L.jitter).toBeCloseTo(Math.sqrt((0.003 ** 2 + 0.003 ** 2 + 0.004 ** 2) / 3), 9);
    expect(L.drift).toBeCloseTo(0.004, 9);
    const none = measureFootContact(
      s.map((x) => ({ ...x, expect: { L: false, R: false } })),
      30,
    );
    expect(none[0]).toMatchObject({ contactFrames: 0, lowAnkle: null, lowToe: null, highAnkle: null, jitter: 0, bob: 0 });
  });
});

describe('locomotion in the payload (contact models retired)', () => {
  it('a pinned production gets legacy 1.0.0 without plans; the spec field still parses but no payload carries it', () => {
    const spec = loadArchive001();
    expect(spec.animation).toBeUndefined();
    const s3 = parseProductionSpec({ ...clone(spec), animation: { contact: 3 } });
    expect(() => parseProductionSpec({ ...clone(spec), animation: { contact: 4 } })).toThrow();
    const shot = spec.shots[0];
    const p = buildPayload(spec, shot, QUALITY.preview);
    expect(p.locomotion).toEqual({ version: '1.0.0', mode: 'legacy', plans: {} });
    expect('contact' in p).toBe(false);
    expect('contact' in buildPayload(s3, s3.shots[0], QUALITY.preview)).toBe(false);
    const k = (x: typeof spec) => visualShotKey(x, shot.id, 'r', 'preview');
    expect(k(s3)).not.toBe(k(spec));
  });

  it('an unpinned production gets one locomotion 2.0.0 plan per character of the shot', () => {
    const spec = parseProductionSpec({ ...clone(loadArchive001()), id: 'archive-copy-unpinned' });
    const i = spec.shots.findIndex((s) => s.characters.length > 0);
    const p = buildPayload(spec, spec.shots[i], QUALITY.preview);
    expect([p.locomotion.version, p.locomotion.mode]).toEqual(['2.0.0', 'plan']);
    expect(Object.keys(p.locomotion.plans).sort()).toEqual(spec.shots[i].characters.map((c) => c.cast).sort());
  });

  it('keys (design D10): the plan is in the key of an unpinned shot, legacy 1.0.0 in a pinned one; the retired contact model only counts when pinned', () => {
    const pinned = loadArchive001();
    const unpinned = parseProductionSpec({ ...clone(pinned), id: 'archive-copy-unpinned' });
    const i = pinned.shots.findIndex((s) => s.characters.length > 0);
    const k = (x: typeof pinned, idx = i) => visualShotKey(x, x.shots[idx].id, 'r', 'preview');
    // the same shot, pinned or not: the runtime draws different locomotion, so the keys differ (the id is not in the key)
    expect(k(unpinned)).not.toBe(k(pinned));
    // the plan ignores the retired contact model, so the key does too
    const contact3 = parseProductionSpec({ ...clone(unpinned), animation: { contact: 3 } });
    expect(k(contact3)).toBe(k(unpinned));
    // a shot without characters still carries the (empty) plan entry and changes only with the pin
    const empty = pinned.shots.findIndex((s) => s.characters.length === 0);
    if (empty >= 0) expect(k(unpinned, empty)).not.toBe(k(pinned, empty));
  });
});
