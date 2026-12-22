/**
 * The runtime controller is a pure function of the shot time (design §6, the M5 rule): evaluating frame t after any
 * sequence of earlier frames gives the same rig as evaluating t alone on a freshly built rig. `point` and `examine`
 * used to read the shoulder and eye world positions before the frame's pose was applied, so their arm targets came
 * from the previous frame (887 mm at the wrist for a point followed by a walk). Every world read now happens after
 * a pose probe of the current frame.
 */
import { describe, expect, it } from 'vitest';
import type { CharacterPlacement } from '../src/core/schema.js';
import { THREE, build, rigState, stateHash, type HarnessCharacter } from './helpers/character-harness.js';

const FPS = 30;
const FRAMES = 90;

function worldOf(rig: ReturnType<typeof build>['rig'], joint: 'wristR' | 'wristL' | 'head') {
  return rig.joints[joint].getWorldPosition(new THREE.Vector3());
}

/** Largest wrist / head distance (mm) between sequential and fresh evaluation, and whether every rig state is equal. */
function sequentialVsFresh(c: HarnessCharacter, mode: 'plan' | 'legacy') {
  const seq = build(c, { locomotion: mode });
  const recorded: Array<{ hash: string; w: Record<string, THREE.Vector3> }> = [];
  for (let f = 0; f < FRAMES; f++) {
    seq.step(f / FPS);
    recorded.push({ hash: stateHash(rigState(seq.rig)), w: { wristR: worldOf(seq.rig, 'wristR'), wristL: worldOf(seq.rig, 'wristL'), head: worldOf(seq.rig, 'head') } });
  }
  let worst = 0;
  let unequal = 0;
  for (let f = 0; f < FRAMES; f += 3) {
    const fresh = build(c, { locomotion: mode });
    fresh.step(f / FPS);
    for (const j of ['wristR', 'wristL', 'head'] as const) worst = Math.max(worst, worldOf(fresh.rig, j).distanceTo(recorded[f].w[j]) * 1000);
    if (stateHash(rigState(fresh.rig)) !== recorded[f].hash) unequal++;
  }
  return { worstMm: worst, unequal };
}

const walkAfter = (first: CharacterPlacement['actions'][number]): HarnessCharacter => ({
  character: 'operator-hale',
  placement: {
    cast: 'c',
    at: [0, 0, 0.6],
    actions: [
      first,
      {
        clip: 'walk',
        start: 1.0,
        path: [
          [0, 0, 0.6],
          [0.8, 0, 2.4],
        ],
      },
    ],
  },
});

for (const mode of ['plan', 'legacy'] as const)
  describe(`runtime controller purity (M5), locomotion ${mode}: sequential == fresh`, () => {
    it('point, then walk: the arm target comes from the current frame', () => {
      const r = sequentialVsFresh(walkAfter({ clip: 'point', start: 0.2, end: 2.0, target: [1.2, 1.4, 2.0] }), mode);
      expect(r.worstMm).toBe(0);
      expect(r.unequal).toBe(0);
    });

    it('examine, then walk: the eyes are read from the current frame', () => {
      const r = sequentialVsFresh(walkAfter({ clip: 'examine', start: 0.2, end: 2.0 }), mode);
      expect(r.worstMm).toBe(0);
      expect(r.unequal).toBe(0);
    });
  });
