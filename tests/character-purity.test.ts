/**
 * The runtime controller is a pure function of the shot time (design §6, the M5 rule): evaluating frame t after any
 * sequence of earlier frames gives the same rig as evaluating t alone on a freshly built rig. `point` and `examine`
 * used to read the shoulder and eye world positions before the frame's pose was applied, so their arm targets came
 * from the previous frame (887 mm at the wrist for a point followed by a walk). Every world read now happens after
 * a pose probe of the current frame.
 *
 * A target on another character (`@b.hand`) was read from that character's rig, which still stood in the previous frame
 * when it was listed after the reader (RC-5: 444 mm at the wrist for a point, and another picture for the other order of
 * the cast). In plan mode every cast target is now read from the other character posed at the same time (cast-stage.ts).
 */
import { describe, expect, it } from 'vitest';
import type { CharacterPlacement } from '../src/core/schema.js';
import { THREE, build, buildShot, harnessPlans, rigState, stateHash, type HarnessCharacter } from './helpers/character-harness.js';

const FPS = 30;
const FRAMES = 90;

function worldOf(rig: ReturnType<typeof build>['rig'], joint: 'wristR' | 'wristL' | 'shoulderR' | 'head') {
  return rig.joints[joint].getWorldPosition(new THREE.Vector3());
}

/** Largest wrist / head distance (mm) between sequential and fresh evaluation, and whether every rig state is equal. */
function sequentialVsFresh(c: HarnessCharacter) {
  const seq = build(c);
  const recorded: Array<{ hash: string; w: Record<string, THREE.Vector3> }> = [];
  for (let f = 0; f < FRAMES; f++) {
    seq.step(f / FPS);
    recorded.push({ hash: stateHash(rigState(seq.rig)), w: { wristR: worldOf(seq.rig, 'wristR'), wristL: worldOf(seq.rig, 'wristL'), head: worldOf(seq.rig, 'head') } });
  }
  let worst = 0;
  let unequal = 0;
  for (let f = 0; f < FRAMES; f += 3) {
    const fresh = build(c);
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

describe('runtime controller purity (M5): sequential == fresh', () => {
  it('point, then walk: the arm target comes from the current frame', () => {
    const r = sequentialVsFresh(walkAfter({ clip: 'point', start: 0.2, end: 2.0, target: [1.2, 1.4, 2.0] }));
    expect(r.worstMm).toBe(0);
    expect(r.unequal).toBe(0);
  });

  it('examine, then walk: the eyes are read from the current frame', () => {
    const r = sequentialVsFresh(walkAfter({ clip: 'examine', start: 0.2, end: 2.0 }));
    expect(r.worstMm).toBe(0);
    expect(r.unequal).toBe(0);
  });
});

describe('targets on another character are read at the same time (RC-5)', () => {
  const a = (clip: 'point' | 'stare' | 'reach', target: string, more: CharacterPlacement['actions'] = []): HarnessCharacter => ({
    character: 'operator-hale',
    placement: { cast: 'a', at: [0, 0, 0.6], actions: [{ clip, start: 0.2, end: 3, target }, ...more] },
  });
  /** b walks past and waves its arms; it looks nowhere, or back at a */
  const b = (...more: CharacterPlacement['actions']): HarnessCharacter => ({
    character: 'ilse-maren',
    placement: { cast: 'b', at: [1.4, 0, -0.5], actions: [{ clip: 'walk', start: 0.1, path: [[1.4, 0, 2.6]], speed: 1.2 }, ...more] },
  });
  const cases: Array<[string, HarnessCharacter, HarnessCharacter]> = [
    ['a points at the hand of b', a('point', '@b.hand'), b()],
    ['a stares at the head of b', a('stare', '@b.head'), b()],
    ['a reaches for the hand of b while b looks back at a', a('reach', '@b.hand'), b({ clip: 'look', start: 0, target: '@a.head' })],
    ['both reach for each other', a('reach', '@b.hand'), b({ clip: 'reach', start: 0.2, end: 3, target: '@a.hand' })],
  ];
  /** Rig states by cast at t. */
  const state = (s: ReturnType<typeof buildShot>, t: number) => {
    s.step(t);
    return Object.fromEntries(s.rigs.map((r) => [r.root.userData.cast as string, r]));
  };
  const apart = (x: ReturnType<typeof state>, y: ReturnType<typeof state>) =>
    Math.max(...Object.keys(x).flatMap((c) => (['wristR', 'wristL', 'head'] as const).map((j) => worldOf(x[c], j).distanceTo(worldOf(y[c], j)) * 1000)));

  it.each(cases)('%s: the same rigs after any earlier frame and in either order of the cast', { timeout: 60_000 }, (_name, x, y) => {
    const opts = { horizon: 4, plans: harnessPlans([x, y], { horizon: 4 }) };
    const [seq, turned] = [buildShot([x, y], opts), buildShot([y, x], opts)];
    let history = 0;
    let order = 0;
    for (let f = 0; f < FRAMES; f++) {
      const now = state(seq, f / FPS);
      order = Math.max(order, apart(now, state(turned, f / FPS)));
      if (f % 10 === 5) for (const cast of [[x, y], [y, x]]) history = Math.max(history, apart(now, state(buildShot(cast, opts), f / FPS))); // prettier-ignore
    }
    expect(history, 'mm between the sequential and a fresh evaluation').toBe(0);
    expect(order, 'mm between the two orders of the cast').toBe(0);
  });

  // regression: one of two that aim at each other was read standing upright, with its arm down
  describe('characters that aim at each other', () => {
    const facing = (clip: 'point' | 'reach', casts: string[], radius: number, from: (i: number) => number = () => 0.2): HarnessCharacter[] =>
      casts.map((cast, i) => {
        const u = (i * 2 * Math.PI) / casts.length;
        return {
          character: ['operator-hale', 'ilse-maren', 'operator-ops11'][i],
          placement: {
            cast,
            at: [Math.sin(u) * radius, 0, Math.cos(u) * radius],
            rotationY: u + Math.PI,
            actions: [{ clip, start: from(i), end: 3.5, target: `@${casts[(i + 1) % casts.length]}.hand` }],
          },
        };
      });
    /** where the arm is, and where it should be for the target as it is drawn now */
    const miss = (s: ReturnType<typeof buildShot>, chars: HarnessCharacter[], i: number) => {
      const rig = s.rigs[i];
      const target = s.ctx.anchor(chars[i].placement.actions[0].target as string);
      const shoulder = worldOf(rig, 'shoulderR');
      const dir = target.clone().sub(shoulder).normalize();
      const wrist = worldOf(rig, 'wristR');
      return {
        degrees: (wrist.clone().sub(shoulder).angleTo(dir) * 180) / Math.PI,
        mm: wrist.distanceTo(target.clone().addScaledVector(dir, -rig.hands.R.reach * 0.92)) * 1000,
      };
    };

    it.each([
      ['a pair 1.6 m apart', ['a', 'b'], 0.8],
      ['a pair 2.5 m apart', ['a', 'b'], 1.25],
      ['a circle of three', ['a', 'b', 'c'], 1.0],
    ] as const)('%s: every pointing arm is on its target', (_name, casts, radius) => {
      const chars = facing('point', [...casts], radius);
      const s = buildShot(chars, { horizon: 4 });
      for (const t of [1, 2, 3]) {
        s.step(t);
        for (const i of casts.keys()) expect(miss(s, chars, i).degrees, `${casts[i]} at ${t} s`).toBeLessThan(2);
      }
    });

    it('two hands that reach for each other meet', () => {
      for (const radius of [0.5, 0.6]) {
        const chars = facing('reach', ['a', 'b'], radius);
        const s = buildShot(chars, { horizon: 4 });
        for (const t of [1, 2, 3]) {
          s.step(t);
          for (const i of [0, 1]) expect(miss(s, chars, i).mm, `${2 * radius} m apart, ${'ab'[i]} at ${t} s`).toBeLessThan(60);
        }
      }
    });

    it('depend on the time alone, and nobody jumps when the other one begins or stops to aim back', { timeout: 60_000 }, () => {
      for (const clip of ['point', 'reach'] as const) {
        const chars = facing(clip, ['a', 'b', 'c'], 0.7, (i) => 0.2 + 0.7 * i);
        chars[1].placement.actions[0].end = 2.5;
        const opts = { horizon: 4, plans: harnessPlans(chars, { horizon: 4 }) };
        const [seq, turned] = [buildShot(chars, opts), buildShot([...chars].reverse(), opts)];
        let last: ReturnType<typeof state> | null = null;
        let before: THREE.Vector3[] = [];
        for (let f = 0; f <= 3.6 * 120; f++) {
          const now = state(seq, f / 120);
          const at = [...'abc'].map((c) => worldOf(now[c], 'wristR'));
          if (last) at.forEach((p, i) => expect(p.distanceTo(before[i]) * 1000, `${clip}: ${'abc'[i]} at ${(f / 120).toFixed(3)} s`).toBeLessThan(45));
          [last, before] = [now, at];
          if (f % 48 === 30) {
            expect(apart(now, state(turned, f / 120))).toBe(0);
            expect(apart(now, state(buildShot(chars, opts), f / 120))).toBe(0);
          }
        }
      }
    });
  });

  it('a pointing arm aims at the hand as it is drawn in this frame', () => {
    // b walks by on the right of a, and on the left: there the right arm waits for the body to turn (GIVE_UP, runtime/ik.ts)
    for (const [x, times] of [
      [-1.4, [0.8, 1.3, 1.9]],
      [1.4, [1.3, 1.9]],
    ] as const) {
      const walker: HarnessCharacter = { character: 'ilse-maren', placement: { cast: 'b', at: [x, 0, -0.5], actions: [{ clip: 'walk', start: 0.1, path: [[x, 0, 2.6]], speed: 1.2 }] } };
      const s = buildShot([a('point', '@b.hand'), walker], { horizon: 4 });
      for (const t of times) {
        const { a: ra } = state(s, t);
        const hand = s.ctx.anchor('@b.hand');
        const shoulder = ra.joints.shoulderR.getWorldPosition(new THREE.Vector3());
        const wrist = worldOf(ra, 'wristR');
        const off = wrist.clone().sub(shoulder).normalize().angleTo(hand.sub(shoulder).normalize());
        expect((off * 180) / Math.PI, `degrees off at ${t} s, b at x = ${x}`).toBeLessThan(1.5);
      }
    }
  });
});
