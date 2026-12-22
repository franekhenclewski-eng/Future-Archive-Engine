/**
 * The runtime controller under locomotion 2.0.0 is a pure function of shot time (design §6): a frame is bitwise the
 * same (Object.is on every root and joint number) whether frames are evaluated in order, in reverse, shuffled, or on a
 * freshly built rig, at 24/25/30/60 fps and for walks starting at 0, 0.013, 0.35, 0.5 and 1.0 s; and the same instant
 * at different frame rates is the same pose.
 *
 * Regression RC-06: under the old `animation.contact: 3` the controller kept plant caches keyed by `toFixed(5)` and fell
 * back to the current phase (`?? phase`), so sequential and fresh evaluation differed (28 of 32 cells, up to 1061.6 mm
 * at the ankle). The plan controller keeps no locomotion state; the old payload field is ignored.
 */
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/schema.js';
import { JOINTS } from '../src/engines/character/runtime/clips.js';
import { THREE, buildShot, harnessPlans, type HarnessCharacter, type HarnessOpts } from './helpers/character-harness.js';

const STARTS = [0, 0.013, 0.35, 0.5, 1.0];
const FPS = [24, 25, 30, 60];
const UNTIL = 4.5;

const walker = (start: number): HarnessCharacter[] => [
  {
    character: 'operator-hale',
    placement: {
      cast: 'c',
      at: [0, 0, -0.6],
      rotationY: 0,
      actions: [
        { clip: 'walk', start, speed: 1, path: [[0, 0, 3.4] as Vec3] },
        { clip: 'stare', start: start + 3.2, target: [1.4, 1.6, 4.0] },
      ],
    },
  },
];

const q = new THREE.Quaternion();
/** Every number of the drawn pose, unrounded: root position and heading, each joint's local position and quaternion. */
function rawState(rig: ReturnType<typeof buildShot>['rigs'][number]): number[] {
  const out = [rig.root.position.x, rig.root.position.y, rig.root.position.z, rig.root.rotation.y];
  for (const j of JOINTS) {
    const o = rig.joints[j];
    q.setFromEuler(o.rotation);
    out.push(o.position.x, o.position.y, o.position.z, q.x, q.y, q.z, q.w);
  }
  return out;
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

function evaluate(chars: HarnessCharacter[], o: HarnessOpts, frames: number[], fps: number): Map<number, number[]> {
  const s = buildShot(chars, o);
  const out = new Map<number, number[]>();
  for (const f of frames) {
    s.step(f / fps);
    out.set(f, rawState(s.rigs[0]));
  }
  return out;
}

function shuffled(xs: number[], seed: number): number[] {
  const a = [...xs];
  let r = seed;
  for (let i = a.length - 1; i > 0; i--) {
    r = (r * 1103515245 + 12345) % 2147483648;
    const j = r % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

describe('locomotion 2.0.0 runtime determinism: order, fresh rig, frame rate', () => {
  for (const contact of [undefined, 3] as const)
    for (const start of STARTS)
      it(`walk at ${start} s${contact ? ' (old animation.contact 3 in the payload)' : ''}: sequential = reverse = shuffled = fresh, all fps`, { timeout: 120_000 }, () => {
        const chars = walker(start);
        const plans = harnessPlans(chars, { horizon: UNTIL + 0.5 });
        const o: HarnessOpts = { plans, contact, horizon: UNTIL + 0.5 };
        const atSecond = new Map<number, number[]>();
        let cells = 0;
        let unequal = 0;
        for (const fps of FPS) {
          const frames = Array.from({ length: Math.floor(UNTIL * fps) + 1 }, (_, k) => k);
          const seq = evaluate(chars, { ...o, fps }, frames, fps);
          const rev = evaluate(chars, { ...o, fps }, [...frames].reverse(), fps);
          const shuf = evaluate(chars, { ...o, fps }, shuffled(frames, 7 + fps), fps);
          for (const f of frames) {
            cells += 2;
            if (!same(seq.get(f)!, rev.get(f)!)) unequal++;
            if (!same(seq.get(f)!, shuf.get(f)!)) unequal++;
          }
          for (const f of frames.filter((k) => k % 7 === 0 || k === frames.length - 1)) {
            cells++;
            if (!same(seq.get(f)!, evaluate(chars, { ...o, fps }, [f], fps).get(f)!)) unequal++;
          }
          // the same instant at every frame rate (whole seconds are frames of all four)
          for (let sec = 0; sec <= UNTIL; sec++) {
            const state = seq.get(sec * fps)!;
            const before = atSecond.get(sec);
            if (before) {
              cells++;
              if (!same(before, state)) unequal++;
            } else atSecond.set(sec, state);
          }
        }
        expect(cells).toBeGreaterThan(1000);
        expect(unequal).toBe(0);
      });
});
