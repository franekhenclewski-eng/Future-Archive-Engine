import { describe, expect, it } from 'vitest';
import { HIP_ABOVE_SEAT, seatedLegs, seatedShoulder } from '../src/engines/character/posture.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { reachIssues, legChain, LEGS } from '../src/pipeline/staging.js';
import { characters } from '../src/engines/character/index.js';
import { props } from '../src/engines/render/library/catalog.js';
import { SUPPORTED_ACTIONS } from '../src/engines/cycles/index.js';
import fs from 'node:fs';

// Golden values shared with the Blender acting library (acting.seated_legs, checked by
// poc/character-visual/blender/tests.py test_seated_legs): the two implementations must agree.
const CHAIN = { hipHeight: 0.9764, thigh: 0.4171, shin: 0.4475, ankleHeight: 0.1107 };
const GOLDEN = [
  { seat: 0.51, hipY: 0.5959, thighPitch: 0.0906, shinTilt: 0, footForward: 0.4154, problem: false },
  { seat: 0.65, hipY: 0.7359, thighPitch: 0.4402, shinTilt: 0, footForward: 0.3773, problem: false },
  { seat: 0.2, hipY: 0.2859, thighPitch: -0.35, shinTilt: 0.7797, footForward: 0.7064, problem: false },
  { seat: 0.8, hipY: 0.8859, thighPitch: 0.6, shinTilt: 0, footForward: 0.3442, problem: true },
];

describe('seated posture geometry', () => {
  it('matches the golden values shared with the Blender acting library', () => {
    for (const g of GOLDEN) {
      const r = seatedLegs(CHAIN, g.seat, 1.79);
      expect(r.hipY).toBeCloseTo(g.hipY, 4);
      expect(r.thighPitch).toBeCloseTo(g.thighPitch, 4);
      expect(r.shinTilt).toBeCloseTo(g.shinTilt, 4);
      expect(r.footForward).toBeCloseTo(g.footForward, 4);
      expect(r.problem !== null).toBe(g.problem);
    }
  });

  it('puts the foot on the floor whenever it reports no problem', () => {
    for (let seat = 0.15; seat <= 0.75; seat += 0.02) {
      const r = seatedLegs(CHAIN, seat, 1.79);
      if (r.problem) continue;
      const ankleY = r.hipY - CHAIN.thigh * Math.sin(r.thighPitch) - CHAIN.shin * Math.cos(r.shinTilt);
      expect(ankleY).toBeCloseTo(CHAIN.ankleHeight, 4);
      expect(r.kneeFlex).toBeCloseTo(r.hipFlex - r.shinTilt, 6);
      expect(r.kneeFlex).toBeGreaterThan(0); // the knee never bends backwards
    }
  });

  it('reports a seat the feet cannot reach and one too low to sit on', () => {
    expect(seatedLegs(CHAIN, 0.8, 1.79).problem).toMatch(/too high.*9 cm/);
    expect(seatedLegs(CHAIN, 0.02, 1.79).problem).toMatch(/too low/);
  });

  it('places the seated shoulder on the seated hip', () => {
    const s = seatedShoulder(1.4726, 1.0036, 0.65, 1.79);
    expect(s.y).toBeCloseTo(0.65 + HIP_ABOVE_SEAT * 1.79 + (1.4726 - 1.0036), 6);
    expect(s.forward).toBe(0);
    const lean = seatedShoulder(1.4726, 1.0036, 0.65, 1.79, 0.3);
    expect(lean.y).toBeLessThan(s.y);
    expect(lean.forward).toBeGreaterThan(0);
  });

  it('uses measured leg chains for cinematic identities and rig proportions otherwise', () => {
    const op = legChain(characters['operator-ops11']);
    expect(op.thigh).toBeGreaterThan(0.35);
    const other = Object.values(characters).find((d) => !('cinematic' in d) || !d.cinematic);
    if (other) expect(legChain(other).thigh).toBeCloseTo(LEGS.thigh * other.height, 6);
  });

  it('is performed by both backends and declared on the seats of the catalog', () => {
    expect(SUPPORTED_ACTIONS).toContain('sit');
    expect(props.stool.seatHeight).toBe(0.65);
    expect(props['office-chair'].seatHeight).toBe(0.51);
  });
});

function seatedSpec(mutate: (s: ProductionSpec) => void): ProductionSpec {
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync('testbeds/testbed-seated-posture/project.json', 'utf8')));
  mutate(spec);
  return spec;
}

describe('staging of seated characters', () => {
  it('reaches the console keyboard seated in the seated testbed', () => {
    expect(reachIssues(seatedSpec(() => {}))).toEqual([]);
  });

  it('tells a standing typist at desk height to sit down', () => {
    const issues = reachIssues(
      seatedSpec((s) => {
        const c = s.shots[0].characters[0];
        c.actions = c.actions.filter((a) => a.clip !== 'sit');
        c.actions[0].target = [-3.66, 0.6, -0.4];
      }),
    );
    expect(issues.map((i) => i.message).join('\n')).toMatch(/seat the character \(sit\)/);
  });

  it('checks the seat height against the seat prop, the feet, the shot span and `at`', () => {
    const msgs = (m: (s: ProductionSpec) => void) =>
      reachIssues(seatedSpec(m))
        .map((i) => i.message)
        .join('\n');
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].target = [0, 0.56, 0.6]))).toMatch(/office-chair "chair" seat is at 0\.51 m/);
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].start = 0.5))).toMatch(/sitting down and standing up are not animated/);
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].target = [0.4, 0.51, 0.6]))).toMatch(/from `at`/);
    expect(
      msgs((s) => {
        s.shots[1].props = [];
        s.shots[1].characters[0].actions[0].target = [0, 0.95, 0.6];
      }),
    ).toMatch(/too high/);
    expect(msgs((s) => (s.shots[1].characters[0].actions[0].target = undefined))).toMatch(/sit without a target/);
  });
});
