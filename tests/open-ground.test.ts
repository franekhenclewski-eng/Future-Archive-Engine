/**
 * Characters on open ground: the dunes of station-exterior, which are drawn from the scene's seed (library/terrain.ts).
 *
 *   - the height function is the drawn mesh: the same vertices as before it was one, and the triangles between them;
 *   - a footprint lies in the plane of the ground under its sole, up to 8 degrees, and is refused where it cannot;
 *   - the feet that the runtime draws meet the owner's limits against that ground, for three seeds, standing and walking, and on
 *     ground of 7.9 degrees, uphill, downhill and across.
 *
 * Regression: the set had no floor outside its level pad, so every character at the anchor `ridge` was refused
 * ("stands outside the set's floor"), and a flat sole there is up to 7 mm out of level.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { setSeedOf } from '../src/core/scenes.js';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec, type CharacterPlacement, type PropPlacement } from '../src/core/schema.js';
import { FOOT_CONTACT_LIMITS, measureFootContact, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { floorSampler, planShot } from '../src/engines/character/index.js';
import { DEG, dist3, sub3, wrap } from '../src/engines/character/gait/frame.js';
import { FIT, MAX_TILT } from '../src/engines/character/gait/ground.js';
import { contactSchedule, sampleAt, type FloorSampler, type Side, type V3 } from '../src/engines/character/gait/index.js';
import { kneeOf } from '../src/engines/character/gait/pelvis.js';
import { environments, floorAt, resolveTarget } from '../src/engines/render/index.js';
import { groundAt, stationTerrain } from '../src/engines/render/library/terrain.js';
import { propBuilders } from '../src/engines/render/runtime/props.js';
import { groundIssues } from '../src/engines/story/ground.js';
import { locomotionIssues } from '../src/engines/story/locomotion.js';
import { buildShot } from './helpers/character-harness.js';
import { builtShot, drawnSet } from './helpers/drawn-sets.js';
import { drawnFoot } from './helpers/drawn-sole.js';
import { planSamples, straight, synthetic } from './helpers/gait-fixtures.js';
import { runRuntime } from './helpers/runtime-foot-samples.js';
import { SKINNED_LEG, skinnedModel } from './helpers/skinned-rig.js';

const SET = 'station-exterior';
const SEEDS = [1001, 7001, 42001];
const RIDGE = environments[SET].anchors.ridge as V3;
const SIDES = ['L', 'R'] as const satisfies readonly Side[];

describe('the terrain function', () => {
  it('has the vertices that the set builder computed before it (sha256 of the heights)', () => {
    const sha = (seed: number) =>
      crypto
        .createHash('sha256')
        .update(new Uint8Array(stationTerrain(seed).heights.buffer))
        .digest('hex')
        .slice(0, 16);
    expect([1001, 7001, 42001, 1983002].map(sha)).toEqual(['ce4c1d40c7a5cfd2', '332cc103ab499ce0', 'feb67264d037ffa0', 'ad41e312948bb189']);
  });

  it.each(SEEDS)('is the drawn ground between the vertices too (seed %i)', { timeout: 120_000 }, async (seed) => {
    const set = await drawnSet(SET, seed);
    let n = 0;
    for (let k = 0; k < 4000; k++) {
      // a low-discrepancy walk over the 180 m around the station
      const [x, z] = [180 * ((k * 0.754877666) % 1) - 90, 180 * ((k * 0.569840291) % 1) - 110];
      const here = floorAt(SET, x, z, seed);
      const ground = set.hits(x, z, here.y! + 2.3);
      if (ground.length !== 1) continue; // something stands there
      n++;
      expect(Math.abs(ground[0].y - here.y!), `(${x.toFixed(2)}, ${z.toFixed(2)})`).toBeLessThan(1e-4);
    }
    expect(n).toBeGreaterThan(3500);
  });

  it('rises as its slope says, has one height for a shot and none without a seed', () => {
    const t = stationTerrain(7001);
    const [a, b] = [groundAt(t, -4, 12.3)!, groundAt(t, -3.9, 12.3)!];
    expect(b.y - a.y).toBeCloseTo(0.1 * a.slope[0], 6);
    expect(floorAt(SET, RIDGE[0], RIDGE[2], 1001).y).not.toBeCloseTo(floorAt(SET, RIDGE[0], RIDGE[2], 7001).y!, 2);
    expect(floorAt(SET, RIDGE[0], RIDGE[2]).y).toBeNull();
    // the pad is level for every seed, and the mesh ends somewhere
    expect(floorAt(SET, 0, -8, 1001)).toEqual({ y: 0, surface: 'ground', range: [0, 0], slope: [0, 0] });
    expect(groundAt(t, 181, 0)).toBeNull();
    expect(floorSampler('lab-interior', 7001)(0, 0)).not.toHaveProperty('slope');
  });
});

/** A plane that rises `deg` toward `to` (rad, 0 = +z), or two of them that meet in a crease at z = 0. */
const slope = (deg: number, to = 0, crease = 0): FloorSampler => {
  const at = (d: number): [number, number] => [Math.tan(d * DEG) * Math.sin(to), Math.tan(d * DEG) * Math.cos(to)];
  return (x, z) => {
    const g = z > 0 ? at(deg + crease) : at(deg);
    return { y: g[0] * x + g[1] * z, level: 'ground', single: true, slope: g };
  };
};

describe('a footprint on open ground', () => {
  it('lies in the plane of the ground, whichever way the foot points', () => {
    for (const to of [0, 40, 90, 200]) {
      const plan = synthetic({ rotationY: 0.3, actions: [], floor: slope(6, to * DEG) });
      expect(plan.issues).toEqual([]);
      for (const { footprint: f } of plan.stances) {
        // the plane rises 6 degrees altogether, along the foot and across it
        expect(Math.hypot(Math.tan(f.tilt![0]), Math.tan(f.tilt![1]) / Math.cos(f.tilt![0]))).toBeCloseTo(Math.tan(6 * DEG), 5);
        expect(Math.tan(f.tilt![0])).toBeCloseTo(Math.tan(6 * DEG) * Math.cos(to * DEG - f.yaw), 5);
      }
      for (const side of SIDES) {
        const { sole } = sampleAt(plan, 0, 'procedural').feet[side];
        const s = slope(6, to * DEG);
        expect(Math.abs(sole.origin[1] - s(sole.origin[0], sole.origin[2]).y!)).toBeLessThan(1e-5);
      }
    }
  });

  it('has no plane on a level floor: the plan is the one of before', () => {
    const level: FloorSampler = () => ({ y: 0, level: 'floor', single: true, slope: [0, 0] });
    const [a, b] = [straight(3, 1), straight(3, 1, 0, { floor: level })];
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(a)).not.toMatch(/"(tilt|ground)"/);
  });

  it('is refused above 8 degrees, and on a crease that a stiff sole cannot follow', () => {
    expect(MAX_TILT).toBe(8);
    expect(synthetic({ actions: [], floor: slope(7.9) }).issues).toEqual([]);
    const steep = synthetic({ actions: [], floor: slope(9) }).issues;
    expect(steep.map((i) => i.code)).toEqual(['steep', 'steep']);
    expect(steep[0].detail).toMatch(/on ground 9° steep \(a foot stands on 8° at most\)/);
    // a crease under the arch: the sole spans it, 285 mm long, within the limits of both sides or not at all
    expect(synthetic({ at: [0, 0, 0], actions: [], floor: slope(0.5, 0, 1) }).issues).toEqual([]);
    expect(synthetic({ at: [0, 0, 0], actions: [], floor: slope(-3, 0, 6) }).issues.map((i) => i.code)).toEqual(['uneven-floor', 'uneven-floor']);
    expect(FIT.into * 1000).toBeLessThan(FOOT_CONTACT_LIMITS.penetrationMm);
    expect(FIT.over * 1000).toBeLessThan(FOOT_CONTACT_LIMITS.liftMm);
  });

  it('is no step of a stair: a walk along the foot of a hill has one foot on it', () => {
    const hill: FloorSampler = (x) => ({ y: Math.max(0, x) * Math.tan(4 * DEG), level: 'ground', single: true, slope: [x > 0 ? Math.tan(4 * DEG) : 0, 0] });
    const plan = straight(3, 1.1, 0, { floor: hill });
    expect(plan.issues.filter((i) => i.code !== 'arrival-shift')).toEqual([]);
    const y = plan.stances.map((s) => s.footprint.origin[1]);
    expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(5e-3);
  });

  it('takes the root of a walk up the hill, without a step in its height', () => {
    const plan = straight(4, 1.1, 0.5, { floor: slope(5, 0, 2) });
    expect(plan.issues.filter((i) => i.code !== 'arrival-shift')).toEqual([]);
    const y = Array.from({ length: 600 }, (_, k) => sampleAt(plan, k / 100, 'procedural').root[1]);
    expect(y[0]).toBeCloseTo(0, 5);
    expect(y[599]).toBeCloseTo(4 * Math.tan(7 * DEG), 2);
    const v = y.slice(1).map((h, k) => (h - y[k]) * 100);
    expect(Math.max(...v.slice(1).map((w, k) => Math.abs(w - v[k])))).toBeLessThan(0.02); // m/s in 10 ms
  });

  // what contact metrics 2.8.0 judge otherwise than 2.7.0, which took the long axis of the sole for the way a knee points: a record of
  // the turned knee passed, and one of the knee as it is drawn now did not
  it('a knee that turns with the raised heel of a walk across a slope is not the one of the plan', () => {
    const floor = slope(7.9, 90 * DEG);
    const plan = straight(2, 1, 0, { floor });
    const { thigh, shin } = plan.drawers.procedural.leg;
    const turned = ({ heel, ball, joints: j }: FootContactSample['feet']['L']): V3 => kneeOf(j.hip, j.ankle, Math.atan2(ball[0] - heel[0], ball[2] - heel[2]), thigh, shin);
    const ikError = (knee?: typeof turned) => {
      const samples = planSamples(plan, 30, 'procedural');
      if (knee) for (const s of samples) for (const side of SIDES) s.feet[side].joints.knee = knee(s.feet[side]);
      return measureFootContact({ samples, schedules: { [plan.cast]: contactSchedule(plan) }, floor: (x, z) => floor(x, z).y, fps: 30 }).ikError.max;
    };
    expect(ikError()).toBeLessThan(1e-3);
    expect(ikError(turned)).toBeGreaterThan(FOOT_CONTACT_LIMITS.ikErrorMm);
  });
});

type Actions = CharacterPlacement['actions'];
const SCENARIOS: Array<[name: string, at: V3, actions: Actions, until: number]> = [
  ['stands', RIDGE, [], 1.5],
  ['walks over the ridge', RIDGE, [{ clip: 'walk', start: 0.3, path: [[-3, 0, 15.5]] }], 5.5],
  ['walks from the pad into the dunes', [-2, 0, -4], [{ clip: 'walk', start: 0, path: [[-3, 0, 1]] }], 6],
  ['turns round', RIDGE, [{ clip: 'turn', start: 0.3, target: [-4, 1.5, 0] }], 4],
  ['kneels', RIDGE, [{ clip: 'kneel', start: 0.3, end: 3.5 }], 5],
];

/** The feet that the runtime draws, on the procedural rig and on a skinned model: the six owner limits, and every vertex of the boots. */
function expectDrawnWithin(seed: number, name: string, at: V3, actions: Actions, until: number, rotationY?: number): void {
  const ground = floorSampler(SET, seed);
  for (const models of [undefined, { a: skinnedModel }]) {
    const opts = { envId: SET, seed, fps: 30, ...(models ? { models, measurements: { a: SKINNED_LEG } } : {}) };
    const chars = [{ character: 'operator-hale', placement: { cast: 'a', at, ...(rotationY === undefined ? {} : { rotationY }), actions } as CharacterPlacement }];
    const { report: r, plans } = runRuntime(chars, { ...opts, until });
    const where = `${name} (${models ? 'model' : 'procedural'})`;
    expect(
      plans.a.issues.filter((i) => !['arrival-shift', 'turn-slow'].includes(i.code)),
      where,
    ).toEqual([]);
    expect(
      plans.a.stances.some((s) => s.footprint.tilt),
      where,
    ).toBe(true);
    expect(r.unmeasured, where).toEqual([]);
    expect(r.drift.n * r.ikError.n, where).toBeGreaterThan(0);
    expect(r.drift.max, where).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
    expect(r.penetration.max, where).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
    expect(r.lift.max, where).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
    expect(r.ikError.max, where).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.ikErrorMm);
    expect(r.discontinuities, where).toEqual([]);
    expect(r.lockLoss.unexplained, where).toEqual([]);
    expect(r.pass, where).toBe(true);
    // the metrics look at chosen points of a boot: here is every vertex of it, over the ground under that vertex
    const s = buildShot(chars, { ...opts, plans });
    let low = Infinity;
    for (let f = 0; f <= until * 30; f += 2) {
      s.step(f / 30);
      for (const side of SIDES) for (const v of Object.values(drawnFoot(s.rigs[0], side)).flat()) low = Math.min(low, v[1] - ground(v[0], v[2]).y!);
    }
    expect(low * -1000, `${where}: into the ground`).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
  }
}

describe.each(SEEDS)('the drawn feet at the ridge, seed %i', (seed) => {
  it.each(SCENARIOS)('%s: the six owner limits, and every vertex of the boots', { timeout: 180_000 }, (name, at, actions, until) => {
    expectDrawnWithin(seed, name, at, actions, until);
  });
});

describe('the drawn feet on the steepest ground that a foot stands on', () => {
  // the ridge is only 1 to 1.4 degrees steep; here the ground rises 7.9 degrees (seed 1001), and both walks leave it over its edges
  const STEEP: V3 = [100.6, 0, -46.7];
  const { slope: rise } = groundAt(stationTerrain(1001), STEEP[0], STEEP[2])!;
  const up = Math.atan2(rise[0], rise[1]);
  const to = (h: number): V3 => [STEEP[0] + 1.6 * Math.sin(h), 0, STEEP[2] + 1.6 * Math.cos(h)];
  it.each([
    ['walks up', up, [{ clip: 'walk', start: 0.3, path: [to(up)] }]],
    ['walks down', up + Math.PI, [{ clip: 'walk', start: 0.3, path: [to(up + Math.PI)] }]],
    ['walks across', up + Math.PI / 2, [{ clip: 'walk', start: 0.3, path: [to(up + Math.PI / 2)] }]],
    ['turns round', up, [{ clip: 'turn', start: 0.3, target: to(up + Math.PI) }]],
  ] as Array<[string, number, Actions]>)('%s: the six owner limits, and every vertex of the boots', { timeout: 180_000 }, (name, heading, actions) => {
    expect(Math.atan(Math.hypot(...rise)) / DEG).toBeGreaterThan(7.8);
    expectDrawnWithin(1001, name, STEEP, actions, 4, heading);
  });

  // regression: the knee bent toward the long axis of the sole, which leaves the way of the walk as the heel rises off ground that
  // is tilted sideways: by 11 degrees here, on every step
  it('the knees of a walk across it bend the way the walk goes, over a raised heel too', { timeout: 120_000 }, () => {
    const heading = up + Math.PI / 2;
    const chars = [{ character: 'operator-hale', placement: { cast: 'a', at: STEEP, rotationY: heading, actions: [{ clip: 'walk', start: 0.3, path: [to(heading)] }] } as CharacterPlacement }];
    for (const models of [undefined, { a: skinnedModel }]) {
      const { samples } = runRuntime(chars, { envId: SET, seed: 1001, fps: 30, until: 3, freshEvery: 90, ...(models ? { models, measurements: { a: SKINNED_LEG } } : {}) });
      let [off, raised] = [0, 0];
      for (const { feet } of samples)
        for (const { joints: j, heel, ball } of Object.values(feet)) {
          const [thigh, leg] = [sub3(j.knee, j.hip), sub3(j.ankle, j.hip)];
          // square to the plane of the leg, on the level: the way its knee bends
          const n = [thigh[1] * leg[2] - thigh[2] * leg[1], 0, thigh[0] * leg[1] - thigh[1] * leg[0]];
          if (Math.hypot(...n) < 0.02) continue; // nearly straight: it bends no way
          off = Math.max(off, Math.abs(wrap(Math.atan2(-n[2], n[0]) - heading)) / DEG);
          raised = Math.max(raised, Math.asin((heel[1] - ball[1]) / dist3(heel, ball)) / DEG);
        }
      expect(raised).toBeGreaterThan(40);
      expect(off, models ? 'model' : 'procedural').toBeLessThan(2);
    }
  });
});

describe('a prop on open ground', () => {
  const prop = (asset: string, at: PropPlacement['at'], rotationY = 0.7, scale = 1): PropPlacement => ({ id: asset, asset, at, rotationY, scale, params: {} });

  // regression: a prop kept its authored height 0, and hovered over a dune or stood in it (a crate 0.75 m over the first of these points, with another seed)
  it.each<V3>([
    [48.57, 0, 18.54],
    [24, 0, 18],
    [100.6, 0, -46.7],
    [0, 0, -14],
  ])('a crate at (%f, %f, %f) stands on the ground under it, along its slope', { timeout: 60_000 }, async (...at) => {
    const { scene } = await builtShot(SET, 1001, { props: [prop('crate', at)] });
    const crate = scene.children[scene.children.length - 1];
    const box = new THREE.Box3().setFromObject(crate.clone());
    expect(box.max.y - box.min.y).toBeGreaterThan(0.6);
    // the four corners of its underside (1.0 x 0.7 m) against the drawn ground under them
    for (const [x, z] of [
      [-0.45, -0.3],
      [0.45, -0.3],
      [-0.45, 0.3],
      [0.45, 0.3],
    ]) {
      const p = crate.localToWorld(new THREE.Vector3(x, 0, z));
      expect(Math.abs(p.y - floorAt(SET, p.x, p.z, 1001).y!), `corner ${x}, ${z}`).toBeLessThan(0.03);
    }
  });

  it('has its target points where the runtime has them, for the plan and the validator too', { timeout: 60_000 }, async () => {
    const props = [prop('unit7', [24, 0, 18], 0.7, 1.2), prop('teleprinter-note', '@unit7.plate')];
    const ctx = await builtShot(SET, 7001, { props });
    for (const ref of ['@unit7', '@unit7.core', '@unit7.plate', '@teleprinter-note']) {
      const t = resolveTarget(SET, ref, { props, cast: [], seed: 7001 });
      const drawn = ctx.anchor(ref);
      expect(t.kind === 'static' && new THREE.Vector3(...t.position).distanceTo(drawn), ref).toBeLessThan(1e-6);
    }
    // the ground there is 32 cm higher than the level pad, and not level
    const flat = resolveTarget(SET, '@unit7.core', { props, cast: [] });
    expect(flat.kind === 'static' && ctx.anchor('@unit7.core').y - flat.position[1]).toBeGreaterThan(0.3);
  });

  it('keeps its authored place on a built floor', async () => {
    const { scene } = await builtShot('lab-interior', 1001, { props: [prop('crate', [0, 0.12, -2.6])] });
    const o = scene.children[scene.children.length - 1];
    expect([...o.position.toArray(), o.rotation.x, o.rotation.y, o.rotation.z].map((x) => x + 0)).toEqual([0, 0.12, -2.6, 0, expect.closeTo(0.7, 9), 0]);
  });

  // regression: the tipped chair of ARCHIVE 001 S10 tilted and lifted the group that placeProp then placed. The lift was always lost
  // (it lay 28 cm deep in the floor), and the tilt since a prop lies along its ground: the chair stood upright.
  it('is placed by its group, which no builder moves: a chair on its side lies on the floor', async () => {
    const tipped = { ...prop('office-chair', [1.25, 0, -1.2]), params: { tipped: true } };
    const ctx = await builtShot('lab-interior', 1001);
    for (const p of [...Object.keys(propBuilders).map((asset) => prop(asset, [0, 0, 0])), tipped]) {
      const o = propBuilders[p.asset](ctx, p);
      expect(
        [...o.position.toArray(), ...o.quaternion.toArray()].map((x) => x + 0),
        p.asset,
      ).toEqual([0, 0, 0, 0, 0, 0, 1]);
    }
    const { scene } = await builtShot('lab-interior', 1001, { props: [tipped] });
    const chair = scene.children[scene.children.length - 1];
    const box = new THREE.Box3().setFromObject(chair, true);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeLessThan(0.65); // upright it is 1.02 m high
    // it rests on a foot and on the edge of its back: on the foot alone, the rest hung 5 to 6 cm over the floor
    const parts: number[] = [];
    chair.traverse((o) => o instanceof THREE.Mesh && parts.push(new THREE.Box3().setFromObject(o, true).min.y));
    const [seat, back, , ...feet] = parts;
    expect(feet).toHaveLength(5);
    expect(Math.min(...feet)).toBeLessThan(0.003);
    expect(back).toBeLessThan(0.003);
    expect(seat).toBeLessThan(0.03);
  });
});

describe('a production with a character in the dunes', () => {
  /** Two shots of the material testbed's operator on the plateau. */
  const production = (at: V3 | string, actions: Actions = [], id = 'testbed-dunes') => {
    const raw = JSON.parse(fs.readFileSync(path.join(paths.testbeds, 'testbed-material-parity', 'project.json'), 'utf8'));
    const shot = { ...raw.shots[1], environment: { template: SET, params: {} }, lighting: { preset: 'night' } };
    shot.characters = [{ ...shot.characters[0], at, rotationY: 0, holding: 'none', actions }];
    raw.id = id;
    raw.shots = [
      { ...structuredClone(shot), id: 'S01' },
      { ...structuredClone(shot), id: 'S02' },
    ];
    return parseProductionSpec(raw);
  };

  // regression: every shot had its own dunes, so the ground under a character changed at a cut
  it('is accepted, and the shots of a scene stand on one ground, those of another scene on their own', () => {
    const spec = production('ridge', [{ clip: 'walk', start: 0.1, path: [[-3.8, 0, 12.7]] }]);
    expect(groundIssues(spec)).toEqual([]);
    expect(locomotionIssues(spec).filter((i) => i.severity === 'error')).toEqual([]);
    const height = (s: typeof spec) =>
      [0, 1].map((i) => {
        const h = Object.values(planShot(s, i).plans)[0].stances[0].footprint.origin[1];
        expect(Math.abs(h - floorAt(SET, RIDGE[0], RIDGE[2], setSeedOf(s, i)).y!)).toBeLessThan(0.01);
        return h;
      });
    const [first, second] = height(spec);
    expect(second).toBe(first);
    // the inputs of the two shots are the same but for the ground: the kept plan of one is not that of the other
    const [here, there] = height({ ...spec, shots: [spec.shots[0], { ...spec.shots[1], environment: { template: SET, params: { place: 'elsewhere' } } }] });
    expect(here).toBe(first);
    expect(Math.abs(here - there)).toBeGreaterThan(0.02);
  });

  it('is refused above or inside the ground, and where the ground is too steep for a foot', () => {
    expect(groundIssues(production([-4, 1.4, 12])).map((i) => i.message)[0]).toMatch(/floats 1\.\d+ m above the ground/);
    expect(groundIssues(production([-4, -1.4, 12])).map((i) => i.message)[0]).toMatch(/inside the ground/);
    // the ridges at the edge of the plateau
    const spec = production([0, 0, 0]);
    const steep = Array.from({ length: 400 }, (_, k): V3 => [100 + (k % 20) * 3, 0, -60 + Math.floor(k / 20) * 6]).find(
      ([x, , z]) => Math.hypot(...floorAt(SET, x, z, setSeedOf(spec, 0)).slope!) > Math.tan(12 * DEG),
    )!;
    const far = production(steep);
    const said = locomotionIssues(far).filter((i) => i.severity === 'error' && i.shot === 'S01');
    expect(said.map((i) => i.message).join()).toMatch(/° steep \(a foot stands on 8° at most\)/);
  });
});
