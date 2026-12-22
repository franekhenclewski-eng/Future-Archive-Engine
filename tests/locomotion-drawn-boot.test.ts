/**
 * The boot that is drawn, not the points that are computed from its joints (RC-7): every check here follows vertices.
 * Raising every boot by 50 mm used to pass the whole locomotion suite, because the heel, ball and tip it measured were
 * derived from the ankle joint and from the plan's own foot.
 *
 *  - the procedural boot is where the plan's foot geometry says it is (the plan rolls the foot over that outline);
 *  - the procedural boot and a skinned identity model stay on the floor and on their footprints while they walk. The
 *    model (helpers/skinned-rig.ts) has its toe joints, its bone axes and its reference pose elsewhere than the
 *    procedural rig, as the MakeHuman identities have: RC-1 (the toes hovered up to 53 mm in push-off, the planted sole
 *    was tilted) and RC-6 (each toe turned about its own joint, not about the line the plan bends the foot at);
 *  - a swinging foot leaves the floor, whatever its pitch: a step onto or off the toes dragged the toe of the boot up to
 *    0.64 m along the floor;
 *  - the knee of a kneel rests on the floor with what is drawn around it (trousers, folds, ribs, pads, guards), also
 *    while the body turns to a target at the side;
 *  - the host gives the plan the measured foot of the model each cast member is drawn with (RC-1, RC-8).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGACY_LOCOMOTION_PRODUCTIONS } from '../src/core/locomotion-pin.js';
import { paths } from '../src/core/paths.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { characters } from '../src/engines/character/characters.js';
import { FOOT_CONTACT_LIMITS } from '../src/engines/character/contact-metrics.js';
import { proceduralGeometry, type FootPose, type Side, type V3 } from '../src/engines/character/gait/index.js';
import { modelLegs, shotLocomotion } from '../src/engines/render/host/render-shot.js';
import { build, buildShot, type HarnessCharacter } from './helpers/character-harness.js';
import { drawnFoot, drawnLeg, lowestY, restFoot, soleOf } from './helpers/drawn-sole.js';
import { SKINNED_LEG, SKINNED_MEASUREMENTS, skinnedModel } from './helpers/skinned-rig.js';

const SIDES = ['L', 'R'] as const satisfies readonly Side[];
const HZ = 60;

const walk = (character: string, speed = 1): HarnessCharacter => ({ character, placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip: 'walk', start: 0.3, path: [[0, 0, 2.6]], speed }] } });

interface Drawn {
  /** highest vertex of the sole while the whole foot stands (mm) */
  planted: number;
  /** highest that the lowest vertex of the foot gets in heel strike and of the toes in push-off (mm) */
  heelStrike: number;
  pushOff: number;
  /** lowest vertex at any time (mm below the floor) */
  penetration: number;
  /** largest move of a sole vertex from where it touched down: the foot's until the heel lifts, the toes' until toe-off */
  drift: number;
  frames: Record<string, number>;
}

/** Walk and stop, following the vertices of both drawn boots against the plan's phases. */
function follow(c: HarnessCharacter, o: Parameters<typeof buildShot>[1] = {}): Drawn {
  const s = buildShot([c], { horizon: 5, ...o });
  const rig = s.rigs[0];
  const out: Drawn = { planted: -Infinity, heelStrike: -Infinity, pushOff: -Infinity, penetration: 0, drift: 0, frames: {} };
  const held: Partial<Record<Side, { foot?: V3[]; toe?: V3[] }>> = { L: {}, R: {} };
  const sole = { L: soleOf(rig, 'L'), R: soleOf(rig, 'R') };
  for (let f = 0; f <= 4.5 * HZ; f++) {
    s.step(f / HZ);
    const plan = (rig.root.userData.identityPlan ?? rig.root.userData.footPlan) as Record<Side, FootPose>;
    for (const side of SIDES) {
      const d = drawnFoot(rig, side);
      const { phase } = plan[side];
      out.frames[phase] = (out.frames[phase] ?? 0) + 1;
      out.penetration = Math.max(out.penetration, -lowestY([...d.foot, ...d.toe]) * 1000);
      const soles = [...d.foot.filter((_, i) => sole[side].foot[i]), ...d.toe.filter((_, i) => sole[side].toe[i])];
      if (phase === 'FF' || phase === 'stand') out.planted = Math.max(out.planted, ...soles.map((v) => v[1] * 1000));
      else if (phase === 'HS') out.heelStrike = Math.max(out.heelStrike, lowestY([...d.foot, ...d.toe]) * 1000);
      else if (phase === 'HO') out.pushOff = Math.max(out.pushOff, lowestY(d.toe) * 1000);
      const flat = phase === 'FF' || phase === 'stand';
      const h = held[side]!;
      h.foot = flat ? (h.foot ?? d.foot) : undefined;
      h.toe = flat || phase === 'HO' ? (h.toe ?? d.toe) : undefined;
      for (const k of ['foot', 'toe'] as const)
        h[k]?.forEach((v, i) => sole[side][k][i] && (out.drift = Math.max(out.drift, Math.hypot(d[k][i][0] - v[0], d[k][i][1] - v[1], d[k][i][2] - v[2]) * 1000)));
    }
  }
  return out;
}

const mm = (d: Drawn) =>
  `planted ${d.planted.toFixed(2)}, heel strike ${d.heelStrike.toFixed(2)}, push-off ${d.pushOff.toFixed(2)}, penetration ${d.penetration.toFixed(2)}, drift ${d.drift.toFixed(2)} mm (${JSON.stringify(d.frames)})`;

/** The owner's limits, on the vertices. */
function onTheFloor(d: Drawn): void {
  expect(d.frames.FF).toBeGreaterThan(20);
  expect(d.frames.HO).toBeGreaterThan(20);
  expect(d.frames.stand).toBeGreaterThan(20);
  expect(d.planted).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
  expect(d.heelStrike).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
  expect(d.pushOff).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
  expect(d.penetration).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
  expect(d.drift).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
}

describe('the procedural boot', () => {
  it('is the outline the plan rolls over the floor, for every character of the library', { timeout: 60_000 }, () => {
    for (const [id, def] of Object.entries(characters)) {
      const { rig } = build({ character: id, placement: { cast: 'c', at: [0, 0, 0], actions: [] } }, { horizon: 1 });
      const g = proceduralGeometry({ height: def.height, frame: def.frame, build: def.build, outfitBase: def.outfit.base }).foot;
      for (const side of SIDES) {
        const rest = restFoot(rig, side); // relative to the ankle; the sole frame has the ankle at height g.ankle
        for (const part of ['foot', 'toe'] as const) {
          // (the shaft rises above the outline, which matters for what can touch the floor)
          const drawn = rest[part].map((v): [number, number] => [v[2], v[1] + g.ankle]);
          for (let a = -80; a <= 80; a += 5) {
            // the support of the drawn part and of its outline in every direction that can point down in a step: nothing
            // is drawn outside the outline (it would go into the floor), and the outline is no more than the facets of the
            // drawn capsules away (they would hover)
            const dir = [Math.sin((a * Math.PI) / 180), -Math.cos((a * Math.PI) / 180)];
            const support = (ps: ReadonlyArray<readonly [number, number]>) => ps.reduce((m, p) => Math.max(m, p[0] * dir[0] + p[1] * dir[1]), -Infinity);
            const off = (support(drawn) - support(g.envelope[part])) * 1000;
            const what = `${id} ${side} ${part}: ${off.toFixed(2)} mm outside the outline at ${a} degrees`;
            expect(off, what).toBeLessThan(0.01);
            expect(off, what).toBeGreaterThan(a === 0 ? -0.01 : -2);
          }
        }
      }
    }
  });

  it('stays on the floor and on its footprints', { timeout: 60_000 }, () => {
    const d = follow(walk('operator-hale'));
    console.log(`procedural boot: ${mm(d)}`);
    onTheFloor(d);
  });
});

describe('a skinned identity model with a foot of its own', () => {
  const identity = () => ({ models: { c: skinnedModel() }, measurements: { c: SKINNED_LEG } });

  it('stays on the floor and on its footprints', { timeout: 60_000 }, () => {
    const d = follow(walk('operator-hale'), identity());
    console.log(`identity boot: ${mm(d)}`);
    onTheFloor(d);
  });

  it('is drawn the same after any earlier frame', { timeout: 60_000 }, () => {
    const c = walk('operator-hale');
    const seq = buildShot([c], { horizon: 5, ...identity() });
    for (const t of [0, 0.9, 2.2, 1.4, 3.1]) {
      const fresh = buildShot([c], { horizon: 5, ...identity() });
      for (const s of [seq, fresh]) s.step(t);
      for (const side of SIDES) expect(drawnFoot(seq.rigs[0], side), `${side} at ${t} s`).toEqual(drawnFoot(fresh.rigs[0], side));
    }
  });

  it('is not drawn on a plan that has another foot than the model', () => {
    const { foot: _foot, ...leg } = SKINNED_LEG;
    expect(() => build(walk('operator-hale'), { ...identity(), measurements: { c: leg } })).toThrow(/no measured foot .*\(estimated\)/);
    expect(() => build(walk('operator-hale'), { ...identity(), measurements: {} })).toThrow(/no measured foot .*\(procedural-fallback\)/);
    // the pinned legacy path has no plan foot and keeps drawing the model
    expect(() => build(walk('operator-hale'), { models: { c: skinnedModel() }, locomotion: 'legacy' })).not.toThrow();
  });
});

/**
 * Travel (mm) of the lowest vertex of each drawn foot along the floor, per swing the largest: its steps from frame to
 * frame while it is less than 1 mm over the floor in both.
 */
function dragged(c: HarnessCharacter, o: Parameters<typeof buildShot>[1] = {}): { travel: number; swings: number; lift: number } {
  const floorY = c.placement.at[1] as number;
  const s = buildShot([c], { horizon: 6.5, ...o });
  const rig = s.rigs[0];
  const out = { travel: 0, swings: 0, lift: Infinity };
  const now: Partial<Record<Side, { travel: number; lift: number; last: V3[] | null }>> = {};
  for (let f = 0; f <= 6 * HZ; f++) {
    s.step(f / HZ);
    const plan = (rig.root.userData.identityPlan ?? rig.root.userData.footPlan) as Record<Side, FootPose>;
    for (const side of SIDES) {
      if (plan[side].phase !== 'swing') {
        const done = now[side];
        // the top of the swing: the lowest vertex is as high as the step's clearance
        if (done) ((out.swings += 1), (out.travel = Math.max(out.travel, done.travel)), (out.lift = Math.min(out.lift, done.lift)));
        delete now[side];
        continue;
      }
      const sw = (now[side] ??= { travel: 0, lift: 0, last: null });
      const d = drawnFoot(rig, side);
      const all = [...d.foot, ...d.toe];
      const k = all.reduce((best, v, i) => (v[1] < all[best][1] ? i : best), 0);
      const up = (all[k][1] - floorY) * 1000;
      sw.lift = Math.max(sw.lift, up);
      if (up < 1 && sw.last) sw.travel += Math.hypot(all[k][0] - sw.last[k][0], all[k][2] - sw.last[k][2]) * 1000;
      sw.last = up < 1 ? all : null;
    }
  }
  return out;
}

describe('a swinging foot leaves the floor', () => {
  const act = (character: string, clip: 'kneel' | 'recoil'): HarnessCharacter => ({ character, placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip, start: 0.5, end: 3 }] } });
  const walkTo = (character: string, at: V3, path: V3[], start: number, speed: number): HarnessCharacter => ({
    character,
    placement: { cast: 'c', at, actions: [{ clip: 'walk', start, path, speed }] },
  });
  const to = (deg: number, r: number): V3 => [r * Math.sin((deg * Math.PI) / 180), 0, r * Math.cos((deg * Math.PI) / 180)];
  /** the lowest vertex is up by a third of a walking step's clearance at least (0.5 · 0.035 of the leg, 14 to 17 mm) */
  const clear = (d: ReturnType<typeof dragged>, swings: number) => {
    expect(d.swings).toBeGreaterThanOrEqual(swings);
    expect(d.travel).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
    expect(d.lift).toBeGreaterThan(12);
  };

  // regression: the clearance raised the origin of the sole only, and a heel that is up by 38 to 55 degrees used it up:
  // the toe slid 580 to 640 mm along the floor in one step of the kneel, 150 to 190 mm in the step back from the recoil
  it.each(['operator-hale', 'jonah-okafor', 'ana-petrov'])('%s: the step back onto the toes of a kneel, the step out of it, and those of a recoil', { timeout: 60_000 }, (id) => {
    clear(dragged(act(id, 'kneel')), 2);
    clear(dragged(act(id, 'recoil')), 2);
  });

  it('a skinned identity model: kneel and recoil', { timeout: 60_000 }, () => {
    const identity = () => ({ models: { c: skinnedModel() }, measurements: { c: SKINNED_LEG } });
    clear(dragged(act('operator-hale', 'kneel'), identity()), 2);
    clear(dragged(act('operator-hale', 'recoil'), identity()), 2);
  });

  // regression: 58 and 59 mm, in the first step of a walk that starts 121 and 90 degrees off the heading
  it('the steps of walks that start far off the heading, on the ground and on a raised floor', { timeout: 60_000 }, () => {
    clear(dragged(walkTo('security-sec02', [0, 0, 0], [to(121, 3)], 0.7, 1.3)), 6);
    clear(dragged(walkTo('kaito-reyes', [-4, 0.35, -1.8], [[1, 0.35, -1.8]], 0.2, 1.2), { envId: 'control-center' }), 6);
  });
});

describe('the drawn knee of a kneel rests on the floor', () => {
  /** lowest vertex of the kneeling leg over the floor (mm): in the whole action, and the range while the pose holds */
  const knee = (character: string, target?: V3, o: Parameters<typeof buildShot>[1] = {}) => {
    const s = buildShot([{ character, placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip: 'kneel', start: 0.5, end: 4, ...(target ? { target } : {}) }] } }], { horizon: 5, ...o });
    const out = { lowest: Infinity, hold: [Infinity, -Infinity], issues: s.ctx.payload.locomotion!.plans.c.issues.map((i) => i.code) };
    for (let f = 0; f <= 4.5 * 30; f++) {
      s.step(f / 30);
      const y = lowestY(drawnLeg(s.rigs[0], 'R')) * 1000;
      out.lowest = Math.min(out.lowest, y);
      if (f > 1 * 30 && f < 3.5 * 30) out.hold = [Math.min(out.hold[0], y), Math.max(out.hold[1], y)];
    }
    return out;
  };
  /** never deeper than the owner's limit, and no gap that shows under a knee that carries the body */
  const rests = (k: ReturnType<typeof knee>) => {
    expect(k.lowest).toBeGreaterThan(-FOOT_CONTACT_LIMITS.penetrationMm);
    expect(k.hold[0]).toBeGreaterThan(-FOOT_CONTACT_LIMITS.penetrationMm);
    expect(k.hold[1]).toBeLessThan(FOOT_CONTACT_LIMITS.liftMm);
  };

  // regression: the plan knew the knee cap only; the folds of the trousers and the ribs of a biosuit went 6 to 11 mm into
  // the floor, and a knee pad stood 5.5 mm over it
  it.each(Object.keys(characters))('%s', { timeout: 60_000 }, (id) => rests(knee(id)));

  // regression: the height of the pelvis was the one of the first complete instant; the body turned on over the planted
  // toes and pushed the knee 10 to 13 mm into the floor (target on the left) or lifted it 4 to 9 mm (on the right)
  it.each([
    ['on the left', [1.5, 0.1, 0.3]],
    ['on the right', [-1.5, 0.1, 0.3]],
  ] as Array<[string, V3]>)('while the body turns to a target %s', { timeout: 60_000 }, (_, target) => {
    for (const id of ['ana-petrov', 'kaito-reyes']) rests(knee(id, target));
    rests(knee('operator-hale', target, { models: { c: skinnedModel() }, measurements: { c: SKINNED_LEG } }));
  });

  // regression: a share of the body's height for every identity; the knee guard went 14 to 20 mm into the floor
  it('a skinned identity model with a knee guard', { timeout: 60_000 }, () => {
    const k = knee('operator-hale', undefined, { models: { c: skinnedModel() }, measurements: { c: SKINNED_LEG } });
    rests(k);
    // the guard is what touches: the plan knows its outline to the millimetre
    expect(k.hold[0]).toBeCloseTo(0, 0);
    expect(k.hold[1]).toBeCloseTo(0, 0);
  });

  // regression: the runtime left the two thigh bones stretched into one line, as the asset's reference pose has them
  it('a skinned identity model bends its knee where the plan has it', { timeout: 60_000 }, () => {
    const model = skinnedModel();
    const s = buildShot([{ character: 'operator-hale', placement: { cast: 'c', at: [0, 0, 0], actions: [{ clip: 'kneel', start: 0.5, end: 4 }] } }], {
      horizon: 5,
      models: { c: model },
      measurements: { c: SKINNED_LEG },
    });
    s.step(2);
    s.rigs[0].root.updateMatrixWorld(true);
    const joint = model.getObjectByName('lowerleg01R')!.matrixWorld.elements;
    expect(joint[13] * 1000).toBeCloseTo(s.ctx.payload.locomotion!.plans.c.drawers.identity.leg.knee * 1000, 1);
  });
});

describe('the host plans each cast member with the foot of its own model', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-model-legs-'));
  const before = process.env.FAE_OUTPUT_DIR;
  const { foot, ...leg } = SKINNED_MEASUREMENTS;
  const asset = (name: string, measurements: unknown) => {
    const dir = path.join(root, '_assets', 'identities', name);
    fs.mkdirSync(dir, { recursive: true });
    if (measurements) fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify({ measurements }));
  };
  beforeAll(() => {
    process.env.FAE_OUTPUT_DIR = root;
    asset('tall', { ...leg, foot, restLeg: { ...leg.restLeg, hipHeight: 1.03 } });
    asset('short', { ...leg, restLeg: { ...leg.restLeg, hipHeight: 0.97 }, foot: { ...foot, ankleSole: 0.099 } });
    asset('no-foot', leg);
    asset('no-file', null);
  });
  afterAll(() => {
    if (before === undefined) delete process.env.FAE_OUTPUT_DIR;
    else process.env.FAE_OUTPUT_DIR = before;
    fs.rmSync(root, { recursive: true, force: true });
  });
  /** A shot with two members of the cast that are the same character. */
  const twins = (id = 'locomotion-twins'): ProductionSpec => {
    const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-tablet-grip', 'project.json'), 'utf8'));
    const operator = raw.cast.find((m: { id: string }) => m.id === 'operator');
    const place = (cast: string, x: number) => ({ cast, at: [x, 0, -0.6], actions: [{ clip: 'walk', start: 0.2, path: [[x, 0, 1.2]] }] });
    return parseProductionSpec({
      ...raw,
      id,
      cast: [...raw.cast, { ...operator, id: 'twin' }],
      shots: raw.shots.map((s: object) => ({ ...s, characters: [place('operator', 0), place('twin', 1.2)] })),
    });
  };

  it('takes the leg of the bind pose, the foot with its ankle above the level sole and the knee from the measurements of the asset', () => {
    expect(modelLegs('tall')).toEqual({ ...SKINNED_LEG, hipHeight: 1.03 });
  });

  it('refuses an asset without a measured foot, but not for a pinned legacy production', () => {
    for (const name of ['no-foot', 'no-file']) {
      expect(() => modelLegs(name)).toThrow(new RegExp(`identity asset ${name}: .* no measured leg and foot`));
      expect(() => shotLocomotion(twins(), 0, { operator: name })).toThrow(/no measured leg and foot/);
      expect(shotLocomotion(twins(LEGACY_LOCOMOTION_PRODUCTIONS[0]), 0, { operator: name })).toEqual({ version: '1.0.0', mode: 'legacy', plans: {} });
    }
  });

  it('keeps two bodies of one character apart (RC-8)', () => {
    for (const models of [
      { operator: 'tall', twin: 'short' },
      { twin: 'short', operator: 'tall' },
      { operator: 'short', twin: 'tall' },
    ] as Array<Record<string, string>>) {
      const { plans } = shotLocomotion(twins(), 0, models);
      for (const cast of ['operator', 'twin']) {
        const own = plans[cast].drawers.identity;
        expect(own.foot.source).toBe('measured');
        expect([own.leg.hipHeight, own.foot.ankle], `${cast}: ${models[cast]}`).toEqual(models[cast] === 'tall' ? [1.03, foot.ankleSole] : [0.97, 0.099]);
      }
    }
    // a cast member drawn by the procedural rig next to one drawn by a model
    expect(shotLocomotion(twins(), 0, { twin: 'tall' }).plans.operator.drawers.identity.foot.source).toBe('procedural-fallback');
  });
});
