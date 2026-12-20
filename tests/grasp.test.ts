import { describe, expect, it } from 'vitest';
import {
  GRASP_ENGINE_VERSION,
  GRASP_STRATEGIES,
  feasibility,
  gripRecord,
  handFingerprint,
  handFromMeasurements,
  objectFingerprint,
  objectSdf,
  planStrategyVersions,
  referenceHand,
  registerStrategy,
  solveGrasp,
  staleGrips,
  type InteractionObject,
  type ObjectShape,
} from '../src/engines/character/system/grasp.js';
import { INTERACTION_OBJECTS, interactionObject } from '../src/engines/character/system/interaction-objects.js';
import { GRASP_LIMITS } from '../src/engines/character/system/props.js';

const handsOf = (len: number) => ({ L: referenceHand('L', len), R: referenceHand('R', len) });
const BODY = { shoulderHalfWidth: 0.19, reach: 0.62 };
const touching = (s: ReturnType<typeof solveGrasp>, i = 0) =>
  Object.entries(s.hands[i]!.digits)
    .filter(([, d]) => d.touching)
    .map(([k]) => k)
    .sort();

// internal Stage 1 maps to global stages 1 and 2
describe('grasp engine: tablet regression (the internal Stage 1 tablet grip contract)', () => {
  const tablet = interactionObject('tablet');

  it('read: the tablet rests flat on the palm and the four fingers, the screen stays clear', () => {
    const s = solveGrasp(tablet, 'read', { hands: handsOf(0.19) });
    expect(s.verdict).toBe('plausible');
    expect(s.plan.hands).toEqual([{ side: 'R', affordance: 'back-face', strategy: 'flat' }]);
    expect(touching(s)).toEqual(['index', 'little', 'middle', 'palm', 'ring']);
    expect(s.metrics.maxPenetrationMm).toBeLessThanOrEqual(1);
    expect(s.issues).toEqual([]);
    expect(s.hands[0]!.issues.join(' ')).not.toMatch(/screen/);
  });

  it('carry: an edge pinch on the top edge, thumb opposing the fingers', () => {
    const s = solveGrasp(tablet, 'carry', { hands: handsOf(0.19) });
    expect(s.verdict).toBe('plausible');
    expect(s.plan.hands[0]!.strategy).toBe('edge-pinch');
    expect(touching(s)).toContain('thumb');
    expect(touching(s)).toContain('index');
    // the thumb and the index press opposite faces of the edge
    const d = s.hands[0]!.digits;
    const dot = d.thumb.normal[0] * d.index.normal[0] + d.thumb.normal[1] * d.index.normal[1] + d.thumb.normal[2] * d.index.normal[2];
    expect(dot).toBeLessThan(-0.3);
  });

  it('present: both hands, left hand on the left edge, right on the right (arms do not cross)', () => {
    const s = solveGrasp(tablet, 'present', { hands: handsOf(0.19), body: BODY });
    expect(s.verdict).toBe('plausible');
    expect(s.plan.hands.map((h) => `${h.side}:${h.affordance}`)).toEqual(['L:left-edge', 'R:right-edge']);
  });
});

describe('grasp engine: adaptation to the hand', () => {
  it('every reference object and intent is solved plausibly for small, reference and large hands', () => {
    for (const len of [0.165, 0.19, 0.215])
      for (const o of INTERACTION_OBJECTS)
        for (const i of o.intents) {
          const s = solveGrasp(o, i.id, { hands: handsOf(len), body: BODY });
          expect(s.verdict, `${len} ${o.id}/${i.id}: ${s.rejected.map((r) => r.reasons.join(', ')).join(' | ')}`).toBe('plausible');
          expect(s.metrics.maxPenetrationMm, `${o.id}/${i.id}`).toBeLessThanOrEqual(1);
          expect(s.metrics.maxRequiredGapMm, `${o.id}/${i.id}`).toBeLessThanOrEqual(2);
        }
  });

  it('the joint angles change with the hand: the same flashlight is closed differently by a small and a large hand', () => {
    const fl = interactionObject('flashlight');
    const a = solveGrasp(fl, 'aim', { hands: handsOf(0.165) });
    const b = solveGrasp(fl, 'aim', { hands: handsOf(0.215) });
    expect(a.hands[0]!.digits.index.joints).not.toEqual(b.hands[0]!.digits.index.joints);
    expect(a.fingerprints.solution).not.toBe(b.fingerprints.solution);
  });

  it('a hand from generated-body measurements uses measured segments when they exist', () => {
    const seg = { finger1: [0.045, 0.035, 0.03], finger2: [0.045, 0.026, 0.019], finger3: [0.05, 0.029, 0.02], finger4: [0.047, 0.027, 0.019], finger5: [0.036, 0.021, 0.016] } as Record<
      string,
      [number, number, number]
    >;
    const m = { handMiddle: 0.19, palmWidth: { L: 0.084, R: 0.085 }, fingers: { L: {}, R: {} }, fingerSegments: { L: seg, R: seg } };
    const h = handFromMeasurements(m, 'R');
    expect(h.digits.index.segments).toEqual([0.045, 0.026, 0.019]);
    expect(h.source).toBe('generated-body');
    expect(h.estimates.join(' ')).not.toMatch(/segment split/);
    const old = handFromMeasurements({ ...m, fingerSegments: undefined, fingers: { L: {}, R: { finger1: 0.1, finger2: 0.08, finger3: 0.09, finger4: 0.085, finger5: 0.07 } } }, 'R');
    expect(old.estimates.join(' ')).toMatch(/chord × 1.06/);
    expect(handFingerprint(h)).not.toBe(handFingerprint(old));
  });

  it('is deterministic', () => {
    const o = interactionObject('rock-sample');
    expect(solveGrasp(o, 'hold', { hands: handsOf(0.19) })).toEqual(solveGrasp(o, 'hold', { hands: handsOf(0.19) }));
  });
});

describe('grasp engine: feasibility, escalation and failure', () => {
  it('a 14 kg crate is refused for one hand and escalated to two (intent hands: auto)', () => {
    const s = solveGrasp(interactionObject('supply-crate'), 'lift', { hands: handsOf(0.19), body: BODY });
    expect(s.verdict).toBe('plausible');
    expect(s.plan.hands).toHaveLength(2);
    const one = s.rejected.filter((r) => r.plan.hands.length === 1);
    expect(one.length).toBeGreaterThan(0);
    expect(one.every((r) => r.reasons.some((x) => /kg on one/.test(x)))).toBe(true);
  });

  it('too heavy for two hands: infeasible, with every rejected plan and its reasons', () => {
    const crate = { ...interactionObject('supply-crate'), id: 'heavy-crate', mass: 80 } as InteractionObject;
    const s = solveGrasp(crate, 'lift', { hands: handsOf(0.19), body: BODY });
    expect(s.verdict).toBe('infeasible');
    expect(s.hands).toEqual([]);
    expect(s.rejected.length).toBeGreaterThan(0);
    expect(s.rejected.every((r) => r.reasons.length > 0)).toBe(true);
  });

  it('grip points further apart than both arms reach are refused', () => {
    const s = solveGrasp(interactionObject('supply-crate'), 'lift', { hands: handsOf(0.19), body: { shoulderHalfWidth: 0.05, reach: 0.2 } });
    expect(s.verdict).toBe('infeasible');
    expect(s.rejected.some((r) => r.reasons.some((x) => /both arms reach/.test(x)))).toBe(true);
  });

  it('an aperture outside the hand span is refused before solving', () => {
    const fl = interactionObject('flashlight');
    const wide = { ...fl.affordances[0]!, aperture: 0.2 };
    expect(feasibility(referenceHand('R'), fl, wide, GRASP_STRATEGIES.cylindrical!, 1).join(' ')).toMatch(/hand lengths/);
  });

  it('a side-specific affordance is not given to the other hand', () => {
    const sc = interactionObject('trigger-scanner');
    const s = solveGrasp(sc, 'hold', { hands: { L: referenceHand('L') } });
    expect(s.verdict).toBe('plausible');
    expect(s.plan.hands[0]).toMatchObject({ side: 'L', affordance: 'grip-l' });
  });

  it('a control out of the digit reach makes the plan fail with the measured distance', () => {
    const sc = interactionObject('trigger-scanner');
    const moved = { ...sc, controls: [{ ...sc.controls[0]!, at: [0, -0.05, 0.03] as [number, number, number], reach: 0.005 }] };
    const s = solveGrasp(moved, 'scan', { hands: handsOf(0.19) });
    expect(s.verdict).toBe('infeasible');
    expect(s.rejected.some((r) => r.reasons.some((x) => /control trigger: the index tip is \d+ mm from it/.test(x)))).toBe(true);
  });

  it('an unknown intent is an error', () => {
    expect(() => solveGrasp(interactionObject('tablet'), 'juggle', { hands: handsOf(0.19) })).toThrow(/no intent/);
  });
});

describe('grasp registry and strategies', () => {
  const tablet = interactionObject('tablet');
  const s = solveGrasp(tablet, 'read', { hands: handsOf(0.19) });
  const rec = gripRecord(s);

  it('a record is current for the same object, hands and engine', () => {
    expect(rec.engine).toBe(GRASP_ENGINE_VERSION);
    expect(staleGrips([rec], { objects: INTERACTION_OBJECTS, hands: rec.hands })).toEqual([]);
  });

  it('is stale when the object changes without a new version, gets a new version, or disappears', () => {
    const edited = { ...tablet, mass: 0.7 };
    expect(staleGrips([rec], { objects: [edited], hands: rec.hands })[0]!.reasons.join(' ')).toMatch(/changed without a new version/);
    expect(staleGrips([rec], { objects: [{ ...tablet, version: '1.1.0' }], hands: rec.hands })[0]!.reasons.join(' ')).toMatch(/tablet@1.0.0 → tablet@1.1.0/);
    expect(staleGrips([rec], { objects: [], hands: rec.hands })[0]!.reasons.join(' ')).toMatch(/no longer exists/);
    expect(objectFingerprint(edited)).not.toBe(objectFingerprint(tablet));
  });

  it('is stale when the hand changes (a body regenerated with other hands)', () => {
    const other = handFingerprint(referenceHand('R', 0.2));
    expect(staleGrips([rec], { objects: INTERACTION_OBJECTS, hands: [other] })[0]!.reasons.join(' ')).toMatch(/not a current hand/);
  });

  it('is stale when the engine version changes', () => {
    expect(staleGrips([{ ...rec, engine: '0.9.0' }], { objects: INTERACTION_OBJECTS, hands: rec.hands })[0]!.reasons.join(' ')).toMatch(/engine 0.9.0/);
  });

  it('the strategy set is open, ids are unique', () => {
    expect(() => registerStrategy({ ...GRASP_STRATEGIES.wrap!, id: 'wrap' })).toThrow(/exists/);
    registerStrategy({ ...GRASP_STRATEGIES.wrap!, id: 'test-wrap-variant' });
    expect(GRASP_STRATEGIES['test-wrap-variant']).toBeDefined();
    delete GRASP_STRATEGIES['test-wrap-variant'];
  });
});

describe('grasp engine: large-diameter wrap (strategy 1.0.0, only where an affordance lists it)', () => {
  // a plain tumbler 70 mm across, taken on its side by the right hand; the hand length sets how wide it is for the hand
  const D = 0.07;
  const tumbler = (strategies: string[]): InteractionObject => ({
    id: 'test-tumbler',
    version: '1.0.0',
    description: 'plain cylinder without a handle (test)',
    shape: { kind: 'cylinder', radius: D / 2, length: 0.12, axis: 'y' },
    mass: 0.3,
    massSource: 'estimate',
    affordances: [{ id: 'body-R', strategies, frame: { position: [-D / 2, 0.03, 0], palmNormal: [1, 0, 0], fingerAxis: [0, 0, 1] }, aperture: D, hands: 'R' }],
    forbidden: [],
    controls: [],
    intents: [{ id: 'carry', hands: 1, affordances: ['body-R'], up: [0, 1, 0] }],
  });
  const POWER = ['cylindrical', 'wrap'];
  const WITH_LARGE = [...POWER, 'large-diameter'];
  const hand = (rel: number) => ({ R: referenceHand('R', D / rel) });

  it('has its own grasp class, 0.4–0.5 hand lengths, starting where the power grasps stop', () => {
    expect(GRASP_LIMITS['power-large-diameter'].aperture).toEqual([0.4, 0.5]);
    expect(GRASP_LIMITS['power-large-diameter'].aperture[0]).toBe(GRASP_LIMITS['power-cylindrical'].aperture[1]);
    expect(GRASP_STRATEGIES['large-diameter']).toMatchObject({ version: '1.0.0', grasp: 'power-large-diameter', palm: 'contact', thumb: 'oppose' });
  });

  it('takes a cylinder 0.41–0.49 hand lengths across, which the power grasps refuse, with the palm and five digits on it', () => {
    for (const rel of [0.41, 0.45, 0.47, 0.49]) {
      expect(solveGrasp(tumbler(POWER), 'carry', { hands: hand(rel) }).verdict, `${rel}`).toBe('infeasible');
      const s = solveGrasp(tumbler(WITH_LARGE), 'carry', { hands: hand(rel) });
      expect(s.verdict, `${rel}`).toBe('plausible');
      expect(s.plan.hands).toEqual([{ side: 'R', affordance: 'body-R', strategy: 'large-diameter' }]);
      expect(touching(s)).toEqual(['index', 'little', 'middle', 'palm', 'ring', 'thumb']);
      expect(s.metrics.maxPenetrationMm).toBeLessThanOrEqual(1);
    }
  });

  it('refuses a cylinder wider than 0.5 hand lengths, with the reason', () => {
    const s = solveGrasp(tumbler(WITH_LARGE), 'carry', { hands: hand(0.52) });
    expect(s.verdict).toBe('infeasible');
    expect(s.rejected.flatMap((r) => r.reasons).join(' ')).toMatch(/large-diameter over 70 mm is 0\.52 hand lengths, outside 0\.4–0\.5/);
  });

  it('changes nothing where a power grasp fits: the same plan and hand, and no strategy versions in the record', () => {
    for (const rel of [0.3, 0.35, 0.39]) {
      const before = solveGrasp(tumbler(POWER), 'carry', { hands: hand(rel) });
      const after = solveGrasp(tumbler(WITH_LARGE), 'carry', { hands: hand(rel) });
      expect(before.verdict).toBe('plausible');
      expect(after.plan).toEqual(before.plan);
      expect(after.hands).toEqual(before.hands);
      expect(planStrategyVersions(after.plan)).toEqual({});
      expect('strategies' in gripRecord(after)).toBe(false);
    }
  });

  it('a grip that used it records the strategy version and is stale when that version changes', () => {
    const s = solveGrasp(tumbler(WITH_LARGE), 'carry', { hands: hand(0.45) });
    const rec = gripRecord(s);
    expect(rec.strategies).toEqual({ 'large-diameter': '1.0.0' });
    const current = { objects: [tumbler(WITH_LARGE)], hands: rec.hands };
    expect(staleGrips([rec], current)).toEqual([]);
    expect(staleGrips([{ ...rec, strategies: { 'large-diameter': '0.9.0' } }], current)[0]!.reasons.join(' ')).toMatch(/strategy large-diameter 0\.9\.0 → 1\.0\.0/);
    expect(staleGrips([{ ...rec, strategies: { 'gone-strategy': '1.0.0' } }], current)[0]!.reasons.join(' ')).toMatch(/strategy gone-strategy 1\.0\.0 no longer exists/);
  });
});

describe('object shapes', () => {
  it('signed distance: negative inside, zero on the surface, positive outside', () => {
    const box: ObjectShape = { kind: 'box', size: [0.2, 0.1, 0.02] };
    expect(objectSdf([0, 0, 0], box)).toBeCloseTo(-0.01, 6);
    expect(objectSdf([0, 0, 0.01], box)).toBeCloseTo(0, 6);
    expect(objectSdf([0, 0, 0.05], box)).toBeCloseTo(0.04, 6);
    const rock = interactionObject('rock-sample').shape;
    expect(objectSdf([0, 0, 0], rock)).toBeCloseTo(-0.03, 6);
  });
});
