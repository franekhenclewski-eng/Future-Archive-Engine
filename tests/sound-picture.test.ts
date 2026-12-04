/** Sound ↔ picture consistency rules: each catches its contradiction and leaves the clean films alone. */
import { describe, expect, it } from 'vitest';
import { flashOnset, soundPictureIssues } from '../src/engines/story/sound-picture.js';
import { clone, loadArchive001 } from './helpers.js';

const spec = loadArchive001();
const shot = (s: typeof spec, id: string) => s.shots.find((x) => x.id === id)!;
const msgs = (s: typeof spec, id: string) =>
  soundPictureIssues(s)
    .filter((i) => i.shot === id)
    .map((i) => i.message);

describe('sound ↔ picture', () => {
  it('ARCHIVE 001 has no contradictions', () => {
    expect(soundPictureIssues(spec)).toEqual([]);
  });

  it('an alarm heard in a calm room', () => {
    const s = clone(spec);
    shot(s, 'S03').audio.sfx.push({ id: 'alarm', at: 0.5, gain: 0 });
    expect(msgs(s, 'S03').some((m) => /"alarm" has no source/.test(m))).toBe(true);
  });

  it('an impact without a flash or shake', () => {
    const s = clone(spec);
    shot(s, 'S05').audio.sfx.push({ id: 'impact-boom', at: 1, gain: 0 });
    expect(msgs(s, 'S05').some((m) => /impact-boom/.test(m))).toBe(true);
  });

  it('a flashlight click with no flashlight', () => {
    const s = clone(spec);
    shot(s, 'S07').audio.sfx.push({ id: 'flashlight-click', at: 1, gain: 0 });
    expect(msgs(s, 'S07').some((m) => /flashlight-click/.test(m))).toBe(true);
  });

  it('footsteps on the wrong floor', () => {
    const s = clone(spec);
    shot(s, 'S03').audio.sfx.push({ id: 'footstep-snow', at: 1, gain: 0 });
    expect(msgs(s, 'S03').some((m) => /footstep-snow.*concrete/.test(m))).toBe(true);
  });

  it('only exterior beds indoors is a contradiction; wind over the room tone is not', () => {
    const s = clone(spec);
    shot(s, 'S04').audio.ambience = ['exterior-wind'];
    expect(msgs(s, 'S04').some((m) => /exterior bed/.test(m))).toBe(true);
    shot(s, 'S04').audio.ambience = ['lab-room-tone', 'exterior-wind'];
    expect(msgs(s, 'S04')).toEqual([]);
  });

  it('a new flash with nothing answering it; a whiteout carried over a cut is not new', () => {
    const s = clone(spec);
    const s09 = shot(s, 'S09');
    s09.audio.sfx = s09.audio.sfx.filter((c) => !['impact-boom', 'whiteout-ring', 'device-charge'].includes(c.id));
    expect(msgs(s, 'S09').some((m) => /flash on screen/.test(m))).toBe(true);
    // S10 opens in the white that S09 ended in
    expect(flashOnset(shot(spec, 'S10'), shot(spec, 'S09'))).toBe(false);
    expect(flashOnset(shot(spec, 'S10'))).toBe(true);
  });

  it('alarm lights with no alarm sound in this or the previous shot', () => {
    const s = clone(spec);
    for (const id of ['S08', 'S09']) shot(s, id).audio.sfx = shot(s, id).audio.sfx.filter((c) => c.id !== 'alarm');
    expect(msgs(s, 'S08').some((m) => /alarm lights on/.test(m))).toBe(true);
  });

  it('a character walking in frame with footsteps off', () => {
    const s = clone(spec);
    shot(s, 'S03').audio.footsteps = false;
    expect(msgs(s, 'S03').some((m) => /footsteps are off/.test(m))).toBe(true);
  });
});
