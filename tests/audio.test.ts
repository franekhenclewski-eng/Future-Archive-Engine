import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SR, StereoBuffer, dbToGain, gainToDb, readWav, writeWav } from '../src/engines/audio/buffer.js';
import { SFX, renderSfx } from '../src/engines/audio/sfx.js';
import { MUSIC_CUES } from '../src/engines/audio/music.js';
import { footstepTimes, evaluateLocomotion } from '../src/engines/character/locomotion.js';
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
  const shot = spec.shots.find((s) => s.id === 'S03')!;
  const walker = shot.characters[0];

  it('footsteps fall only while the character is walking', () => {
    const steps = footstepTimes(shot.environment.template, walker, shot.duration, 30);
    expect(steps.length).toBeGreaterThan(2);
    for (const t of steps) expect(evaluateLocomotion(shot.environment.template, walker, t).walking).toBe(true);
  });

  it('a walk moves the character along its path at documentary pace', () => {
    const a = evaluateLocomotion(shot.environment.template, walker, 0.5);
    const b = evaluateLocomotion(shot.environment.template, walker, 1.5);
    const d = Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]);
    expect(d).toBeGreaterThan(0.3);
    expect(d).toBeLessThan(1.6);
  });
});
