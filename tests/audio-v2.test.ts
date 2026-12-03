import { describe, expect, it } from 'vitest';
import { SFX, renderSfx } from '../src/engines/audio/sfx.js';
import { ACOUSTICS, SFX_V2 } from '../src/engines/audio/sfx-v2.js';
import { MUSIC_CUES } from '../src/engines/audio/music.js';
import { environments } from '../src/engines/render/library/catalog.js';
import { STRUCTURES } from '../src/engines/story/structures.js';

const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

describe('audio library v2', () => {
  it.each(Object.keys(SFX_V2))('%s renders audible, finite, peak-safe and deterministic', (id) => {
    expect(SFX[id]).toBe(SFX_V2[id]);
    const a = renderSfx(id, SFX[id].loop ? 3 : undefined, 7);
    const b = renderSfx(id, SFX[id].loop ? 3 : undefined, 7);
    expect(a.L.every(Number.isFinite) && a.R.every(Number.isFinite)).toBe(true);
    expect(a.peak()).toBeLessThanOrEqual(0.978);
    expect(rms(a.L) + rms(a.R)).toBeGreaterThan(1e-4);
    expect(Array.from(a.L.slice(0, 4000))).toEqual(Array.from(b.L.slice(0, 4000)));
  });

  it('every environment has room acoustics, an ambience and a footstep sound of its own', () => {
    for (const env of Object.values(environments)) {
      expect(ACOUSTICS[env.id], env.id).toBeTruthy();
      for (const a of env.defaultAmbience) expect(SFX[a], `${env.id} ambience ${a}`).toBeTruthy();
      expect(SFX[`footstep-${env.footstepSurface}`], `${env.id} footsteps`).toBeTruthy();
    }
    // no set reuses the generic lab room tone except the lab itself
    const generic = Object.values(environments)
      .filter((e) => e.defaultAmbience.includes('lab-room-tone'))
      .map((e) => e.id);
    expect(generic).toEqual(['lab-interior']);
  });

  it.each(Object.keys(MUSIC_CUES))('music cue %s follows the plan: silence after the cut, audible before', (cue) => {
    const buf = MUSIC_CUES[cue]({
      duration: 12,
      intensity: [
        [0, 0.3],
        [8, 1],
        [12, 0.2],
      ],
      cutAt: 8,
      motifAt: [0.2, 11],
      seed: 3,
    });
    const at = (t0: number, t1: number) => rms(buf.L.slice(Math.round(t0 * 48000), Math.round(t1 * 48000)));
    expect(at(5, 7.5)).toBeGreaterThan(0.005);
    expect(at(8.2, 8.7)).toBeLessThan(at(5, 7.5) * 0.35);
    expect(buf.L.every(Number.isFinite)).toBe(true);
  });

  it('every narrative structure names an existing music cue', () => {
    for (const st of Object.values(STRUCTURES)) expect(MUSIC_CUES[st.music], st.id).toBeTruthy();
  });
});
