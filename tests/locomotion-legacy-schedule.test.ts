/**
 * The contact schedule of legacy locomotion (character/locomotion.ts legacyContactSchedule): a pinned production is
 * measured against the walk clip's own stance windows, not against what the runtime drew.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type CharacterPlacement } from '../src/core/schema.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS } from '../src/core/locomotion-pin.js';
import { buildTimeline } from '../src/core/timeline.js';
import { characters, evaluateLocomotion, legacyContactSchedule, type ContactSchedule } from '../src/engines/character/index.js';

const ENV = 'lab-interior';
const placement = (actions: unknown[]): CharacterPlacement => ({ cast: 'walker', at: [0, 0, 0], rotationY: 0, holding: 'none', expression: 'neutral', actions }) as never;

/** The clip window of a foot at a walk phase (runtime/clips.ts walkClip: flat 0.15–0.7 of a stance of 0.6 cycles). */
function kindAt(phase: number): string {
  const x = phase - Math.floor(phase);
  return x < 0.09 ? 'HS-FF' : x < 0.42 ? 'FF-HO' : x < 0.6 ? 'HO-TO' : 'swing';
}

/** Every instant belongs to exactly one window per foot, of the kind the clip and the root motion say. */
function check(p: CharacterPlacement, gait: number, horizon: number, env = ENV): ContactSchedule {
  const s = legacyContactSchedule(env, p, gait, horizon);
  for (const side of ['L', 'R'] as const) {
    const ws = s.windows.filter((w) => w.side === side);
    expect(ws[0].t0).toBe(0);
    expect(ws[ws.length - 1].t1).toBe(horizon);
    for (let i = 1; i < ws.length; i++) expect(ws[i].t0).toBe(ws[i - 1].t1);
    for (let t = 0.0005; t < horizon; t += 0.0071) {
      const w = ws.find((x) => t >= x.t0 && t < x.t1)!;
      if (Math.min(t - w.t0, w.t1 - t) < 1e-6) continue;
      const l = evaluateLocomotion(env, p, t, gait);
      expect(`${side} ${t.toFixed(4)} ${w.kind}`).toBe(`${side} ${t.toFixed(4)} ${l.walking ? kindAt(l.phase + (side === 'R' ? 0.5 : 0)) : 'stand'}`);
    }
  }
  return s;
}

describe('legacyContactSchedule', () => {
  it('a character that never walks stands on both whole soles for the whole shot', () => {
    const s = legacyContactSchedule(ENV, placement([{ clip: 'type', start: 0.5 }]), 1, 4);
    expect(s).toEqual({
      cast: 'walker',
      version: '1.0.0',
      windows: ['L', 'R'].map((side) => ({ side, t0: 0, t1: 4, stance: null, kind: 'stand', active: ['heel', 'ball', 'tip'], footprint: null })),
    });
  });

  it('a walk follows the clip windows of each foot, between two stands', () => {
    const s = check(placement([{ clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 3]] }]), 1, 5);
    const L = s.windows.filter((w) => w.side === 'L');
    const R = s.windows.filter((w) => w.side === 'R');
    // the walk starts at phase 0: the left foot at its heel strike, the right one half a cycle later, on its toes
    expect(L.slice(0, 5).map((w) => w.kind)).toEqual(['stand', 'HS-FF', 'FF-HO', 'HO-TO', 'swing']);
    expect(R.slice(0, 4).map((w) => w.kind)).toEqual(['stand', 'HO-TO', 'swing', 'HS-FF']);
    expect(L.find((w) => w.kind === 'FF-HO')!.active).toEqual(['heel', 'ball']);
    expect(R.find((w) => w.kind === 'HO-TO')!.active).toEqual(['ball', 'tip']);
    expect(R.find((w) => w.kind === 'swing')!.reason).toBe('start-step');
  });

  it('covers a gait factor, an authored end, a second walk that takes over, and a walk that goes nowhere', () => {
    check(placement([{ clip: 'walk', start: 0.3, speed: 1.2, path: [[0, 0, 3]], end: 1.4 }]), 0.92, 4);
    check(
      placement([
        { clip: 'walk', start: 0.2, speed: 1, path: [[0, 0, 4]] },
        { clip: 'walk', start: 1.7, speed: 0.8, path: [[1, 0, 2]] },
      ]),
      1,
      6,
    );
    const still = check(
      placement([
        { clip: 'walk', start: 0, speed: 1, path: [[0, 0, 3]] },
        { clip: 'walk', start: 1.1, speed: 1, path: [] },
      ]),
      1,
      2.2,
    );
    expect(still.windows.some((w) => w.kind === 'stand')).toBe(false);
  });

  it('never explains a lost contact: only swings carry a reason', () => {
    const s = check(placement([{ clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 1.4]] }]), 1, 3);
    expect(s.windows.filter((w) => w.active.length && w.reason)).toEqual([]);
    expect(s.windows.filter((w) => w.reason === 'settle')).toHaveLength(1);
  });

  it('every walking character of the pinned productions has a complete schedule', () => {
    let walks = 0;
    for (const id of LEGACY_LOCOMOTION_PRODUCTIONS) {
      const spec = parseProductionSpec(JSON.parse(fs.readFileSync(new URL(`../projects/${id}/project.json`, import.meta.url), 'utf8')));
      const tl = buildTimeline(spec);
      spec.shots.forEach((shot, i) => {
        for (const c of shot.characters) {
          if (!c.actions.some((a) => a.clip === 'walk')) continue;
          walks++;
          const def = characters[spec.cast.find((m) => m.id === c.cast)!.character];
          check(c, def.gait, shot.duration + tl.shots[i].handle, shot.environment.template);
        }
      });
    }
    expect(walks).toBeGreaterThan(0);
  });
});
