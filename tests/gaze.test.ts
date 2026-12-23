/**
 * How far the head turns towards a target (src/engines/character/gaze.ts): a continuous function of the target's direction
 * on either side and behind, the same in both renderers (src/engines/cycles/blender/gaze.py, run here by python3).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GAZE, gazeSide, gazeTurn } from '../src/engines/character/gaze.js';
import { paths } from '../src/core/paths.js';

const RAD = Math.PI / 180;
const LIMIT = 70;
const turn = (deg: number, side: 1 | -1, distance?: number) => gazeTurn(deg * RAD, side, LIMIT * RAD, distance) / RAD;

describe('the turn of the head towards a target (gaze.ts)', () => {
  it('follows a target in front exactly and stops at the limit on either side, whichever shoulder it would look over', () => {
    for (const side of [1, -1] as const) {
      for (let d = -LIMIT; d <= LIMIT; d += 5) expect(turn(d, side)).toBeCloseTo(d, 9);
      expect(turn(90, side)).toBeCloseTo(LIMIT, 9);
      expect(turn(-90, side)).toBeCloseTo(-LIMIT, 9);
    }
  });

  it('looks behind over the chosen shoulder and never jumps, all the way round', () => {
    for (const side of [1, -1] as const) {
      for (const d of [100, 150, 179, 180, 181, 189]) expect(turn(side * d, side), `${d} degrees`).toBeCloseTo(side * LIMIT, 9);
      let most = 0;
      for (let d = -540; d < 540; d += 0.25) most = Math.max(most, Math.abs(turn(d + 0.25, side) - turn(d, side)) / 0.25);
      // degrees of the head for a degree of the target: smoothstep over the 80 degrees in which it comes round
      expect(most).toBeLessThan((1.5 * 2 * LIMIT) / ((GAZE.TURN_FROM - GAZE.TURN_TO) / RAD) + 0.01);
    }
  });

  it('has no side for a target straight above or below the eyes', () => {
    expect(turn(60, 1, 0)).toBeCloseTo(0, 9);
    expect(turn(60, 1, GAZE.NEAR)).toBeCloseTo(60, 9);
    expect(turn(60, 1, GAZE.NEAR / 2)).toBeCloseTo(30, 9);
  });

  it('chooses the shoulder where the target first lies behind, the left one for a target straight behind', () => {
    const over = (...deg: number[]) => gazeSide(deg.map((d) => d * RAD));
    expect(over(0, 40, 80, 60)).toBe(1); // never behind
    expect(over(0, -80, -100, 170, 100)).toBe(-1);
    expect(over(0, 95, 200, -100)).toBe(1);
    expect(over(180, 179.9, -179.95)).toBe(1); // rounding does not choose
    expect(over(180, -179.5, -150)).toBe(-1); // where it goes from there does
    expect(over(360 - 120)).toBe(-1);
  });

  it('is the same rule in Blender', () => {
    const angles = Array.from({ length: 145 }, (_, i) => -720 + i * 10 + 0.37);
    const cases = [1, -1].flatMap((side) => angles.flatMap((a) => [0.05, 0.2, 1].map((d) => [a, side, d])));
    const ways = [[0, -80, -100, 170], [180, 179.9, -179.5, -150], [0, 40], [180, 180], [-200]];
    const script = `import sys, json; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); import gaze; c, w = json.load(sys.stdin); print(json.dumps([[gaze.turn(a, s, ${LIMIT}.0, d) for a, s, d in c], [gaze.side(x) for x in w]]))`;
    const r = spawnSync('python3', ['-c', script, path.join(paths.root, 'src', 'engines', 'cycles', 'blender')], { encoding: 'utf8', input: JSON.stringify([cases, ways]) });
    expect(r.status, r.stderr).toBe(0);
    const [turns, sides] = JSON.parse(r.stdout) as [number[], number[]];
    turns.forEach((x, i) => expect(x, `case ${cases[i]}`).toBeCloseTo(turn(cases[i][0], cases[i][1] as 1 | -1, cases[i][2]), 8));
    expect(sides).toEqual(ways.map((w) => gazeSide(w.map((d) => d * RAD))));
  });
});
