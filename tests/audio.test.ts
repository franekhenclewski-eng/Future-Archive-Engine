import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SR, StereoBuffer, dbToGain, gainToDb, readWav, writeWav } from '../src/engines/audio/buffer.js';
import { SFX, renderSfx } from '../src/engines/audio/sfx.js';
import { MUSIC_CUES } from '../src/engines/audio/music.js';
import { shotFootsteps } from '../src/engines/audio/footsteps.js';
import { planShot, rootAt } from '../src/engines/character/index.js';
import { loadArchive001 } from './helpers.js';

describe('audio buffers', () => {
  it('WAV round-trips (float and 16-bit)', () => {
    const b = new StereoBuffer(SR / 10);
    for (let i = 0; i < b.length; i++) {
      b.L[i] = Math.sin(i / 10) * 0.5;
      b.R[i] = Math.cos(i / 13) * 0.25;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-wav-'));
    for (const fmt of ['f32', 's16'] as const) {
      const f = path.join(dir, `t-${fmt}.wav`);
      writeWav(f, b, fmt);
      const r = readWav(f);
      expect(r.length).toBe(b.length);
      const tol = fmt === 'f32' ? 1e-6 : 1 / 16000;
      for (let i = 0; i < b.length; i += 97) {
        expect(Math.abs(r.L[i] - b.L[i])).toBeLessThan(tol);
        expect(Math.abs(r.R[i] - b.R[i])).toBeLessThan(tol);
      }
    }
    fs.rmSync(dir, { recursive: true });
  });

  it('dB conversions are inverse', () => {
    expect(gainToDb(dbToGain(-14))).toBeCloseTo(-14, 9);
  });
});

describe('procedural sound library', () => {
  it('every SFX renders finite, non-silent, non-clipping audio deterministically', () => {
    for (const id of Object.keys(SFX)) {
      const a = renderSfx(id, Math.min(1.5, SFX[id].defaultDuration), 3);
      const b = renderSfx(id, Math.min(1.5, SFX[id].defaultDuration), 3);
      const peak = a.peak();
      expect(Number.isFinite(peak), id).toBe(true);
      expect(peak, id).toBeGreaterThan(1e-4);
      expect(peak, id).toBeLessThanOrEqual(1.0001);
      expect(a.L[1234 % a.length]).toBe(b.L[1234 % b.length]);
    }
  });

  it('music cue is registered', () => {
    expect(MUSIC_CUES['archive-tension']).toBeDefined();
  });
});

describe('locomotion (shared by animation and footstep audio)', () => {
  const spec = loadArchive001();
  const index = spec.shots.findIndex((s) => s.id === 'S03');
  const shot = spec.shots[index];
  const { cast } = shot.characters[0];
  const plan = planShot(spec, index).plans[cast];

  it('footsteps fall only while the character is walking', () => {
    const steps = shotFootsteps(spec, index, shot.duration)[cast];
    expect(steps.length).toBeGreaterThan(2);
    for (const { t } of steps) expect(plan.walks.some((w) => t >= w.start && t <= w.tArrive + 0.5)).toBe(true);
  });

  it('a walk moves the character along its path at documentary pace', () => {
    const [a, b] = [0.5, 1.5].map((t) => rootAt(plan, t).position);
    const d = Math.hypot(b[0] - a[0], b[2] - a[2]);
    expect(d).toBeGreaterThan(0.3);
    expect(d).toBeLessThan(1.6);
  });
});
