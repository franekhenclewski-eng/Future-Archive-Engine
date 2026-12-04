/** Frontal face close-ups on uncovered stylised faces are flagged; lost profiles, backs and visors are not. */
import { describe, expect, it } from 'vitest';
import { faceAngle, frontalFaceIssues } from '../src/engines/story/faces.js';
import { clone, loadArchive001 } from './helpers.js';

const spec = loadArchive001();

describe('frontal face close-ups', () => {
  it('angles: in front 0°, beside 90°, behind 180°', () => {
    expect(faceAngle([0, 0, 0], 0, [0, 1.6, 2])).toBeCloseTo(0);
    expect(faceAngle([0, 0, 0], 0, [2, 1.6, 0])).toBeCloseTo(90);
    expect(faceAngle([0, 0, 0], 0, [0, 1.6, -2])).toBeCloseTo(180);
  });

  it('ARCHIVE 001 has none', () => {
    expect(frontalFaceIssues(spec)).toEqual([]);
  });

  it('the old reaction close-up (camera ~15° off the face) is flagged; a lost profile and a visor are not', () => {
    const s = clone(spec);
    const shot = s.shots.find((x) => x.characters.length && x.environment.template === 'lab-interior')!;
    shot.characters = shot.characters.slice(0, 1);
    const c = shot.characters[0];
    c.at = [-1.5, 0, -6.6];
    c.rotationY = Math.PI; // facing −z
    c.framing = undefined;
    shot.camera.size = 'close';
    shot.camera.rig = { type: 'dolly', from: { position: [-1.8, 1.56, -7.75], target: [-1.5, 1.6, -6.6] }, to: { position: [-1.77, 1.56, -7.63], target: [-1.5, 1.6, -6.6] }, easing: 'easeInOutSine' };
    expect(frontalFaceIssues(s).some((i) => i.shot === shot.id && /uncovered face/.test(i.message))).toBe(true);
    // lost profile: camera beside and behind
    shot.camera.rig = { type: 'static', position: [-0.4, 1.62, -6.2], target: [-1.5, 1.52, -6.8] };
    expect(frontalFaceIssues(s).filter((i) => i.shot === shot.id)).toEqual([]);
    // a sealed visor covers the face
    shot.camera.rig = { type: 'static', position: [-1.8, 1.56, -7.75], target: [-1.5, 1.6, -6.6] };
    s.cast.find((m) => m.id === c.cast)!.character = 'mira-solberg';
    expect(frontalFaceIssues(s).filter((i) => i.shot === shot.id)).toEqual([]);
  });
});
