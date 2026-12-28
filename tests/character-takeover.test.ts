/**
 * One action takes the head or an arm over from another in the Three.js rig (locomotion plan), and nothing jumps: every
 * joint moves by the weights of the actions. Regressions, per 1/30 s: the head went from one shoulder to the other when
 * its target, or the body under the head, passed straight behind (157 to 161 degrees), and to the target of a second action
 * at once (133 degrees); an arm that let go of a target behind it went round the other side of the body (0.81 m), an arm on
 * its way to a target that passed behind the turning body did so too (up to 1.02 m), and an arm that held a prop went to a recoil
 * and back in one frame (0.46 to 0.63 m).
 */
import { describe, expect, it } from 'vitest';
import type { CharacterPlacement } from '../src/core/schema.js';
import { THREE, build } from './helpers/character-harness.js';

/** The largest turn of the head (degrees) and the largest way of either wrist (mm), each in 1/30 s. */
function steps(character: string, seconds: number, fps: number, placement: Partial<CharacterPlacement> & Pick<CharacterPlacement, 'at' | 'actions'>) {
  const { rig, step } = build({ character, placement: { cast: 'c', ...placement } }, { fps, horizon: seconds + 0.1 });
  const pose = () => ({
    face: new THREE.Vector3(0, 0, 1).applyQuaternion(rig.joints.head.getWorldQuaternion(new THREE.Quaternion())),
    hands: [rig.joints.wristL, rig.joints.wristR].map((j) => j.getWorldPosition(new THREE.Vector3())),
  });
  const out = { head: 0, hand: 0 };
  step(0);
  let last = pose();
  for (let f = 1; f < seconds * fps; f++) {
    step(f / fps);
    const now = pose();
    out.head = Math.max(out.head, (THREE.MathUtils.radToDeg(last.face.angleTo(now.face)) * fps) / 30);
    for (const i of [0, 1]) out.hand = Math.max(out.hand, (last.hands[i].distanceTo(now.hands[i]) * 1000 * fps) / 30);
    last = now;
  }
  return out;
}

// a turn of the head by 140 degrees in the 0.4 s of an action's blend goes 17.5 degrees in the fastest 1/30 s
const HEAD = 20;

describe('the gaze of the Three.js rig does not jump', () => {
  const at: [number, number, number] = [0, 0, 0.6];
  const look = (start: number, end: number, target: [number, number, number]) => ({ clip: 'look' as const, start, end, target });
  const cases: Array<[string, string, number, number, Parameters<typeof steps>[3]]> = [
    ['a second action with another target', 'researcher-hb04', 3.6, 30, { at, actions: [{ clip: 'crouch-inspect', start: 0.2, end: 3.2, target: [-0.5, 0.05, 0.9] }, look(1.4, 2.6, [3, 1.7, 2.5])] }],
    ['a target that passes behind a turning character', 'researcher-hb04', 4, 30, { at, actions: [{ clip: 'turn', start: 0.3, end: 2.6, target: [0, 1.4, -3] }, look(0.2, 3.6, [-0.02, 1.4, -1.5])] }],
    ['a target straight behind a walking character', 'operator-ops11', 4, 30, { at: [0, 0, -1], actions: [{ clip: 'walk', start: 0.2, path: [[0, 0, 1.6]] }, look(0.8, 3.4, [0, 1.6, -4])] }],
    ['a target that a walking character passes', 'operator-ops11', 4.5, 30, { at: [-1.2, 0, 0.6], actions: [{ clip: 'walk', start: 0.2, path: [[1.6, 0, 0.6]] }, look(0.3, 4.2, [0.35, 1.5, 0.62])] }],
    ['a target straight behind a standing character', 'security-sec02', 3, 25, { at, actions: [look(0.4, 2.6, [0, 1.5, -3])] }],
  ];
  for (const [name, character, seconds, fps, placement] of cases)
    it(name, () => {
      expect(steps(character, seconds, fps, placement).head).toBeLessThan(HEAD);
    });
});

describe('the arms of the Three.js rig go from one action to the next by their weights', () => {
  const at: [number, number, number] = [0, 0, 0.6];
  // a startled arm goes 0.29 m in its fastest 1/30 s
  const HAND = 320;
  const recoil = { clip: 'recoil' as const, start: 0.5, end: 2.4 };
  const cases: Array<[string, string, number, number, Parameters<typeof steps>[3], number]> = [
    ['an arm that lets go of a target behind it', 'operator-ops11', 3, 30, { at, actions: [{ clip: 'point', start: 0.4, end: 2.4, target: [0.4, 1.5, -2.5] }] }, 200],
    ['an arm that goes to a target behind it', 'operator-ops11', 3, 30, { at, actions: [{ clip: 'reach', start: 0.4, end: 2.4, target: [2.18, 1.15, -0.82] }] }, 200],
    ['two hands that let go of a target behind them', 'operator-ops11', 3, 30, { at, actions: [{ clip: 'operate', start: 0.4, end: 2.4, target: [-0.04, 1.15, -0.1] }] }, 200],
    ['a recoil with a tablet carried at the side', 'researcher-hb04', 3, 30, { at, holding: 'tablet', grip: 'carry', actions: [recoil] }, HAND],
    ['a recoil with a tablet read from', 'operator-ops11', 3, 30, { at, holding: 'tablet', grip: 'read', actions: [recoil] }, HAND],
    ['an examination with a torch in the hand', 'operator-ops11', 3, 30, { at, holding: 'flashlight', actions: [{ clip: 'examine', start: 0.5, end: 2.4 }] }, HAND],
    [
      'a recoil while a hand reaches out (its elbow is bent past a right angle)',
      'operator-ops11',
      3.4,
      60,
      {
        at: [-0.78, 0, 0.27],
        rotationY: 2.45,
        actions: [
          { clip: 'reach', start: 0, end: 2.17, target: [-0.325, 0.984, -0.059] },
          { clip: 'recoil', start: 0.77, end: 3.03 },
        ],
      },
      HAND,
    ],
  ];
  for (const [name, character, seconds, fps, placement, limit] of cases)
    it(name, () => {
      expect(steps(character, seconds, fps, placement).hand).toBeLessThan(limit);
    });
});
