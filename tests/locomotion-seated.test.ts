/**
 * Seated characters in locomotion 2.0.0 (RC-3): the plan has a footprint for each foot of a sitting character, the
 * runtime solves both legs onto them, and the pelvis rests on the seat.
 *
 * Regression: the plan had no seated stance (it kept the standing footprints under the seat) and the runtime drew the
 * seated layer's leg angles on the idle pelvis, whose roll swung both feet: 35.0 mm drift, 5.9 mm into the floor and
 * 5.3 mm above it in testbed-seated-posture S01, and no IK target at all to measure the feet against.
 *
 * Sitting down and getting up are planned motion (gait/sitting.ts), for every sit of a shot. Regression: a sit that began
 * or ended inside a shot cut the pose, both feet 0.4 m at once (19 discontinuities, 6 unexplained lock losses, no issue),
 * and only the first sit was planned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type CharacterPlacement } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { prng } from '../src/core/math.js';
import { FOOT_CONTACT_LIMITS, measureFootContact } from '../src/engines/character/contact-metrics.js';
import { characters } from '../src/engines/character/characters.js';
import { contactSchedule, footstepEvents, planCharacter, rootAt, sampleAt, type CharacterPlan, type Side, type V3 } from '../src/engines/character/gait/index.js';
import { HIP_ABOVE_SEAT, seatedLegs } from '../src/engines/character/posture.js';
import { actingEnvelope } from '../src/engines/character/runtime/acting-pelvis.js';
import { shotLocomotion } from '../src/engines/render/host/render-shot.js';
import { buildShot, type HarnessCharacter } from './helpers/character-harness.js';
import { drawnFoot, lowestY } from './helpers/drawn-sole.js';
import { STEP_HEEL_SPEED, heelRiseSpeeds, synthetic, syntheticInput } from './helpers/gait-fixtures.js';
import { footSamplesOf, runRuntime } from './helpers/runtime-foot-samples.js';

const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir('testbed-seated-posture'), 'project.json'), 'utf8')));
const SIDES = ['L', 'R'] as const satisfies readonly Side[];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('seated characters: testbed-seated-posture as production plans and draws it', () => {
  for (const id of ['S01', 'S02', 'S03'])
    it(`${id}: the feet stay on their footprints, measured with IK targets and on the drawn boot`, { timeout: 120_000 }, () => {
      const index = spec.shots.findIndex((s) => s.id === id);
      const shot = spec.shots[index];
      const fps = spec.format.fps;
      const plans = shotLocomotion(spec, index).plans as Record<string, CharacterPlan>;
      const chars = shot.characters.map((c): HarnessCharacter => ({ character: spec.cast.find((m) => m.id === c.cast)!.character, placement: c as CharacterPlacement }));
      const opts = { envId: shot.environment.template, fps, plans };
      const s = buildShot(chars, opts);
      const frames = Math.round(shot.duration * fps);
      const samples = [];
      // the drawn boot, vertex by vertex: the sole vertices of the first frame, followed over the whole shot
      let drift = 0;
      let low = Infinity;
      let high = -Infinity;
      const first: Partial<Record<Side, V3[]>> = {};
      for (let f = 0; f < frames; f++) {
        s.step(f / fps);
        samples.push(...footSamplesOf(s.rigs, f, f / fps));
        for (const side of SIDES) {
          const d = drawnFoot(s.rigs[0], side);
          const all = [...d.foot, ...d.toe];
          first[side] ??= all;
          low = Math.min(low, lowestY(all));
          high = Math.max(high, lowestY(d.foot), lowestY(d.toe));
          all.forEach((v, i) => {
            if (first[side]![i][1] < 1e-3) drift = Math.max(drift, dist(v, first[side]![i]));
          });
        }
      }
      const report = measureFootContact({
        samples,
        schedules: Object.fromEntries(Object.entries(plans).map(([c, p]) => [c, contactSchedule(p)])),
        floor: () => 0,
        fps,
        frames,
        resample: (t) => {
          s.step(t);
          return footSamplesOf(s.rigs, t * fps, t);
        },
      });
      const mm = (m: number) => (m * 1000).toFixed(3);
      console.log(
        `${id}: drift ${report.drift.max.toFixed(3)} penetration ${report.penetration.max.toFixed(3)} lift ${report.lift.max.toFixed(3)} ik ${report.ikError.max.toFixed(3)} n ${report.ikError.n} lock losses ${report.lockLoss.unexplained.length} | drawn boot: drift ${mm(drift)} lowest ${mm(low)} segment high ${mm(high)}`,
      );
      expect(report.unmeasured).toEqual([]);
      expect(report.ikError.n).toBeGreaterThan(0);
      expect(report.pass).toBe(true);
      expect(drift * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.driftMm);
      expect(-low * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.penetrationMm);
      expect(high * 1000).toBeLessThanOrEqual(FOOT_CONTACT_LIMITS.liftMm);
    });
});

// Regression: the heel had 60 ms to rise, however far it had to: up to 31° (55° over a low floor) when a foot stood 0.26 m from
// the hips. It snapped off the floor at up to 3.1 m/s, 78 mm in one frame of 24 fps.
describe('the steps to and from a seat', () => {
  it.each(Object.keys(characters))('%s: no heel snaps off the floor, at any seat height and on both bodies', (who) => {
    for (const seat of [0.41, 0.46, 0.5, 0.55]) {
      const raw = structuredClone(spec);
      const shot = raw.shots[0];
      raw.cast = [{ ...raw.cast[0], id: 'c', character: who }];
      raw.shots = [shot];
      shot.duration = 7;
      const at = shot.characters[0].at as V3;
      shot.characters = [{ ...shot.characters[0], cast: 'c', actions: [{ clip: 'sit', start: 1, end: 4, target: [at[0], at[1] + seat, at[2]] }] } as CharacterPlacement];
      const plan = (shotLocomotion(raw, 0).plans as Record<string, CharacterPlan>).c;
      for (const drawer of ['procedural', 'identity'] as const) {
        const rises = heelRiseSpeeds(plan, drawer);
        expect(rises.map((r) => r.step)).toEqual(['stand->seated.L', 'stand->seated.R', 'seated->balance.L', 'seated->balance.R']);
        for (const r of rises) expect(r.speed, `${drawer}, seat ${seat} m, ${r.step} at ${r.at.toFixed(2)}s`).toBeLessThan(STEP_HEEL_SPEED);
      }
    }
  });
});

describe('seated characters: the plan', () => {
  const H = 1.75;
  const SEAT: V3 = [0.4, 0.5, 0.2];
  const sit = (o: { start?: number; end?: number; more?: CharacterPlacement['actions']; seat?: V3; rotationY?: number } = {}) =>
    synthetic({
      height: H,
      at: [SEAT[0], 0, SEAT[2]],
      rotationY: o.rotationY ?? 0.5,
      horizon: 6,
      actions: [{ clip: 'sit', start: o.start ?? 0, ...(o.end === undefined ? {} : { end: o.end }), target: o.seat ?? SEAT } as never, ...(o.more ?? [])],
    });
  const kinds = (p: CharacterPlan) => p.stances.map((s) => `${s.kind}.${s.side}`);

  it('stands both feet in front of the seat, as far as the seated legs reach, with the hips over the seat', () => {
    const p = sit();
    const leg = p.drawers.procedural.leg;
    const want = seatedLegs({ ...leg, ankleHeight: p.drawers.procedural.foot.ankle }, SEAT[1], H);
    expect(kinds(p)).toEqual(['seated.L', 'seated.R']);
    expect(p.issues).toEqual([]);
    const forward = [Math.sin(0.5), Math.cos(0.5)];
    const left = [Math.cos(0.5), -Math.sin(0.5)];
    for (const [i, side] of [
      [0, 1],
      [1, -1],
    ]) {
      const o = p.stances[i].footprint;
      const d = [o.origin[0] - SEAT[0], o.origin[2] - SEAT[2]];
      expect(d[0] * forward[0] + d[1] * forward[1]).toBeCloseTo(want.footForward, 5);
      expect(d[0] * left[0] + d[1] * left[1]).toBeCloseTo(side * p.body.stanceHalfWidth, 5);
      expect(o.origin[1]).toBe(0);
      expect(o.yaw).toBeCloseTo(0.5, 9);
    }
    for (const drawer of ['procedural', 'identity'] as const)
      for (const t of [0, 1.234, 5]) {
        const s = sampleAt(p, t, drawer);
        expect(s.seated).toBe(true);
        expect(s.pelvis.yaw).toBe(0);
        expect(s.pelvis.list).toBe(0);
        expect(Math.abs(s.pelvis.offset[0])).toBe(0);
        expect(Math.abs(s.pelvis.offset[2])).toBe(0);
        expect(s.pelvis.offset[1]).toBeCloseTo(SEAT[1] + HIP_ABOVE_SEAT * H, 5);
        for (const side of SIDES) expect(s.feet[side]).toMatchObject({ phase: 'stand', contact: ['heel', 'ball', 'tip'], toe: 0 });
      }
    const windows = contactSchedule(p).windows;
    expect(windows.map((w) => [w.side, w.kind, w.t0, w.t1])).toEqual([
      ['L', 'stand', 0, 6],
      ['R', 'stand', 0, 6],
    ]);
  });

  it('the seat holds the body: an action of a sitting character does not turn it or make it step', () => {
    const p = sit({ rotationY: 0, more: [{ clip: 'operate', start: 0, target: [2, 1, 0.2] } as never] });
    expect(kinds(p)).toEqual(['seated.L', 'seated.R']);
    expect(Math.max(...p.heading.v) - Math.min(...p.heading.v)).toBe(0);
    expect(footstepEvents(p)).toEqual([]);
  });

  it('a sit inside a shot, on the floor point under the seat: two steps there, down, up, two steps back', () => {
    const p = sit({ start: 1, end: 5 });
    expect(p.issues).toEqual([]);
    expect(kinds(p)).toEqual(['stand.L', 'stand.R', 'seated.L', 'seated.R', 'balance.L', 'balance.R']);
    const [s] = p.sits!;
    // one motion after the other, the hips with the feet, up at the end of the action
    expect([s.step[0], s.step[1], s.down[0], s.down[1], s.up[0], s.up[1]]).toEqual([...[s.step[0], s.step[1], s.down[0], s.down[1], s.up[0], s.up[1]]].sort((a, b) => a - b));
    expect(s.step[0]).toBeGreaterThan(1);
    expect(s.down[1] - s.down[0]).toBeCloseTo(0.8, 9);
    expect(s.up).toEqual([5 - 0.8, 5]);
    // every footprint that a foot leaves is left by a swing, and every step makes a sound
    for (const st of p.stances.slice(2)) {
      expect(st.reason).toBe('authored-step');
      expect(st.swing!.clearance).toBeGreaterThan(0.02);
    }
    for (const st of p.stances) {
      expect(st.hs <= st.ff && st.ff <= st.ho && st.ho <= st.to).toBe(true);
      if (st.next !== null) expect(p.stances[st.next].hs - st.to).toBeGreaterThan(0.25);
    }
    expect(footstepEvents(p)).toHaveLength(4);
    // seated in between, standing over the root before and afterwards
    const at = (t: number) => sampleAt(p, t, 'procedural');
    const free = at(0.5).pelvis.offset[1];
    expect(at(0.5).seat).toBeUndefined();
    expect(at((s.down[1] + s.up[0]) / 2)).toMatchObject({ seat: 1, seated: true });
    expect(at((s.down[1] + s.up[0]) / 2).pelvis.offset[1]).toBeCloseTo(SEAT[1] + HIP_ABOVE_SEAT * H, 5);
    const half = at((s.down[0] + s.down[1]) / 2);
    expect(half.seat).toBeCloseTo(0.5, 6);
    expect(half.seated).toBeUndefined();
    expect(half.lean).toBeGreaterThan(0.3);
    const last = at(6);
    expect(last.seat).toBeUndefined();
    expect(last.pelvis.offset[1]).toBeCloseTo(free, 3);
    expect(Math.hypot(last.pelvis.offset[0], last.pelvis.offset[2])).toBeLessThan(1e-6);
  });

  it('in front of the seat no foot moves at all: only the pelvis goes down, back and up', () => {
    const p = synthetic({ height: H, at: [SEAT[0], 0, SEAT[2] + 0.42], horizon: 6, actions: [{ clip: 'sit', start: 1, end: 4, target: SEAT } as never] });
    expect(p.issues).toEqual([]);
    expect(kinds(p)).toEqual(['stand.L', 'stand.R']);
    const seated = sampleAt(p, 2.5, 'procedural');
    expect(seated.seated).toBe(true);
    expect([seated.root[0] + seated.pelvis.offset[0], seated.root[2] + seated.pelvis.offset[2]].map((v) => +v.toFixed(5))).toEqual([SEAT[0], SEAT[2]]);
  });

  it('the hips never fall: under 0.6 g on the way down and up', () => {
    for (const p of [sit({ start: 1, end: 5 }), sit({ end: 1.1 })]) {
      const y = (t: number) => sampleAt(p, t, 'procedural').pelvis.offset[1];
      const d = 0.02;
      let most = 0;
      for (let t = d; t < 6 - d; t += 0.01) most = Math.max(most, Math.abs(y(t + d) - 2 * y(t) + y(t - d)) / d ** 2);
      expect(most).toBeGreaterThan(2);
      expect(most).toBeLessThan(0.6 * 9.81);
    }
  });

  it('a walk ends the sit: the character is up and has stepped back in time to walk off', () => {
    const walk = (start: number) => sit({ rotationY: 0, more: [{ clip: 'walk', start, path: [[0.4, 0, 2.6]] } as never] });
    const p = walk(3);
    expect(kinds(p).slice(0, 4)).toEqual(['seated.L', 'seated.R', 'balance.L', 'balance.R']);
    expect(p.walks[0].start).toBe(3);
    expect(p.sits![0].up[1]).toBeLessThan(p.sits![0].home[0]);
    expect(p.stances[3].ff).toBeLessThanOrEqual(3 + 1e-9);
    expect(kinds(p).filter((k) => k.startsWith('seated') || k.startsWith('stand'))).toHaveLength(2);
    expect(footstepEvents(p)).toHaveLength(p.walks[0].steps + 2);
    expect(sampleAt(p, 5.5, 'procedural').seat).toBeUndefined();
    // no time to get up and step back: said, and the character stands
    const short = walk(1.2);
    expect(short.issues.find((i) => i.code === 'sit-room')!.detail).toMatch(/too long before the walk at 1\.20s: start that at \d\.\d\ds or later/);
    expect(short.sits).toBeUndefined();
  });

  it('every sit of a shot is planned; between two close ones the feet stay in front of the seat', () => {
    const both = (from: number, end: number) => sit({ end: 1.5, more: [{ clip: 'sit', start: from, end, target: SEAT } as never] });
    const close = both(2.5, 4);
    expect(close.issues).toEqual([]);
    expect(close.sits).toHaveLength(2);
    expect(kinds(close)).toEqual(['seated.L', 'seated.R', 'balance.L', 'balance.R']);
    for (const t of [0.5, 3.3]) expect(sampleAt(close, t, 'procedural').pelvis.offset[1]).toBeCloseTo(SEAT[1] + HIP_ABOVE_SEAT * H, 2);
    const apart = sit({ end: 1, more: [{ clip: 'sit', start: 2.4, target: SEAT } as never] });
    expect(kinds(apart)).toEqual(['seated.L', 'seated.R', 'balance.L', 'balance.R', 'seated.L', 'seated.R']);
    expect(sampleAt(apart, 5.9, 'procedural').seated).toBe(true);
    // two that touch are one, and one that lasts to the end of the shot stays through the tail
    expect(both(1.5, 4).sits).toHaveLength(1);
  });

  it('a sit that ends with the shot does not get up in the tail after it', () => {
    const p = (shotDuration?: number) =>
      planCharacter({ ...syntheticInput({ height: H, at: [SEAT[0], 0, SEAT[2]], horizon: 6, actions: [{ clip: 'sit', start: 0, end: 5, target: SEAT } as never] }), shotDuration });
    expect(sampleAt(p(5), 4.9, 'procedural').seated).toBe(true);
    expect(sampleAt(p(5), 5.5, 'procedural').seated).toBe(true);
    expect(sampleAt(p(8), 4.9, 'procedural').seated).toBeUndefined();
  });

  it('what cannot be planned is an issue that names the fix, never silence', () => {
    const detail = (p: CharacterPlan) => p.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail);
    expect(detail(sit({ start: 1, end: 2 }))).toEqual([
      expect.stringMatching(
        /^sit at 1s: sitting down and getting up again take, with the steps to the seat, 2\.\d\d s: let it end at 3\.\d\ds or later; it needs no steps when the character stands 0\.4\d m in front of the seat, or leave its end out to stay seated$/,
      ),
    ]);
    const place = (at: V3, rotationY = 0) => synthetic({ height: H, at, rotationY, horizon: 6, actions: [{ clip: 'sit', start: 1, target: SEAT } as never] });
    for (const p of [place([SEAT[0], 0, SEAT[2] - 0.42]), place([SEAT[0], 0, SEAT[2] + 1]), place([SEAT[0] + 0.4, 0, SEAT[2]]), place([SEAT[0], 0, SEAT[2] + 0.42], Math.PI)]) {
      expect(detail(p)).toEqual([
        expect.stringMatching(
          /^sit at 1s: the character stands \d\.\d\d m from the seat with its back \d+° off it; let it stand .* 0\.4\d m in front of the seat or on the floor point under it, and turn its back to the seat/,
        ),
      ]);
      expect(p.sits).toBeUndefined();
    }
    const nowhere = synthetic({ height: H, at: [SEAT[0], 0, SEAT[2]], horizon: 6, actions: [{ clip: 'sit', start: 1 } as never] });
    expect(detail(nowhere)).toEqual([expect.stringMatching(/has no seat: give its target the seat point/)]);
    // over before the walk that it overlaps ends
    const walked = synthetic({
      height: H,
      at: [SEAT[0], 0, SEAT[2] - 3],
      horizon: 8,
      actions: [{ clip: 'walk', start: 0, path: [[SEAT[0], 0, SEAT[2]]] } as never, { clip: 'sit', start: 1, end: 2, target: SEAT } as never],
    });
    expect(detail(walked)).toEqual([expect.stringMatching(/is over before the character stands: it walks until \d\.\d\ds/)]);
  });

  // regression: the message advised a `turn`, which turns back no sooner; only a later sit helps
  it('a sit too soon after a look to the side names the first start at which the character has turned back', () => {
    const plan = (actions: Array<{ clip: string; start: number; end?: number; target?: V3 }>) => synthetic({ height: H, at: [0, 0, 0], horizon: 16, actions: actions as never });
    const to = (deg: number): V3 => [1.5 * Math.sin((deg * Math.PI) / 180), 1.3, 1.5 * Math.cos((deg * Math.PI) / 180)];
    const sitAt = (start: number) => ({ clip: 'sit', start, target: [0, SEAT[1], -0.42] as V3 });
    const refused = (p: CharacterPlan) => p.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail);
    const rnd = prng(4122);
    const tenth = (x: number) => Math.round(x * 10) / 10;
    const looks = [
      [{ clip: 'stare', start: 1, end: 4, target: to(120) }],
      ...Array.from({ length: 10 }, (_, i) => {
        const first = { clip: 'stare', start: 1, end: tenth(2.5 + 2 * rnd()), target: to(360 * rnd()) };
        const start = tenth(first.end + 0.5 * rnd());
        return i % 2 ? [first] : [first, { clip: 'point', start, end: tenth(start + 1.5 + 2 * rnd()), target: to(360 * rnd()) }];
      }),
    ];
    let named = 0;
    for (const seen of looks) {
      const last = Math.max(...seen.map((x) => x.end));
      const start = tenth(last + 0.1);
      const why = refused(plan([...seen, sitAt(start)]));
      if (!why.length) continue;
      const [, first] = /start the sit at (\d+\.\d\d)s or later$/.exec(why[0]) ?? [];
      expect(first, why[0]).toBeDefined();
      named++;
      for (const later of [0, 0.1, 0.5, 1.3]) expect(refused(plan([...seen, sitAt(tenth(Number(first) + later))])), `${why[0]}, ${later} s later`).toEqual([]);
      if (Number(first) - 0.1 > start) expect(refused(plan([...seen, sitAt(tenth(Number(first) - 0.1))]))).toHaveLength(1);
    }
    expect(named).toBeGreaterThan(5);
    expect(refused(plan([...looks[0], sitAt(5)]))).toEqual([
      expect.stringMatching(/^sit at 5s: the character stands 0\.42 m from the seat with its back 39° off it: it has not turned back yet from the `stare` at 1s; start the sit at 5\.80s or later$/),
    ]);
    // the times that docs/FOOT_CONTACT.md gives: how long after a look (its side, its length) the sit can begin
    for (const [deg, lasts, gap] of [
      [70, 2, 0.6],
      [120, 2, 0.6],
      [120, 3, 1.8],
    ])
      expect(refused(plan([{ clip: 'stare', start: 1, end: 1 + lasts, target: to(deg) }, sitAt(tenth(1 + lasts + gap))])), `${deg}° for ${lasts} s`).toEqual([]);
  });

  // regression: hips at rest set out on no way home that ends within half a second, not even before a sit, which no walk or hold takes over: a figure
  // that had looked 13° to the side sat down askew, after two steps and 0.9 s late, and stayed so
  it('a sit that begins as a look to the side ends: the hips turn back alone, and the character sits down at once', () => {
    for (const clip of ['stare', 'press'])
      for (const deg of [6, 10, 13, 18, 20, 25, -10, -18]) {
        const at = (far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
        const actions = [
          { clip, start: 1, end: 3, target: at(1.4, 1.4) },
          { clip: 'sit', start: 3, target: [0, 0.47, -0.42] },
        ];
        const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 8, actions: actions as never });
        const name = `${clip} at ${deg}°`;
        expect(plan.issues, name).toEqual([]);
        // (the hips turn 20° at most, and 1.4° of those are the room that they leave)
        expect(Math.abs((rootAt(plan, 6).heading * 180) / Math.PI), name).toBeLessThan(Math.max(0, Math.abs(deg) - 20) + 1.5);
        expect(
          plan.stances.filter((x) => x.hs > 1),
          name,
        ).toHaveLength(Math.abs(deg) > 20 ? 2 : 0);
      }
  });

  // regression: the hips set out for an action that began just before the sit, or as the character sat down, and it sat askew for the rest of the shot
  it('an action that begins just before a sit, or with it or after it, does not turn the character away from its seat', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const sat = (start: number, ...others: Array<{ clip: string; start: number; end: number; target: V3 }>) => {
      const actions = [...others, { clip: 'sit', start, target: [0, 0.47, -0.42] }].sort((x, y) => x.start - y.start);
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 10, actions: actions as never });
      const name = JSON.stringify(actions);
      expect(
        plan.issues.filter((i) => i.code !== 'turn-slow'),
        name,
      ).toEqual([]);
      expect(Math.abs((rootAt(plan, 6).heading * 180) / Math.PI), name).toBeLessThan(1.5);
      expect(
        plan.stances.filter((x) => x.hs > 0),
        name,
      ).toEqual([]);
    };
    for (const deg of [30, 40, 60, -40]) {
      for (const start of [2.6, 2.7, 2.9]) sat(3, { clip: 'stare', start, end: 5, target: at(deg, 1.4, 1.3) });
      for (const [sit, start] of [
        [3, 3],
        [3.2, 3.2],
        [3.2, 3.4],
        [3.4, 3.5],
      ])
        for (const first of [0, 13, -18]) sat(sit, { clip: 'examine', start: 1, end: 3, target: at(first, 1.4, 1.3) }, { clip: 'type', start, end: start + 4, target: at(deg, 0.7, 1.1) });
      for (const [start, sit] of [
        [3.5, 3.6],
        [3.6, 4],
        [4, 4.3],
      ])
        for (const first of [0, 18, -13]) sat(sit, { clip: 'press', start: 1, end: 3, target: at(first, 1.2, 1.3) }, { clip: 'point', start, end: start + 4, target: at(deg, 0.7, 1.1) });
    }
  });

  // regression: hips at rest set out on no turn that ends within half a second, not even on the rest of one that brings the back to the seat: the figure
  // took two small steps, sat down 0.9 s late and stayed 10 to 25° askew, or the sit was refused
  it('a `turn` that sets the back to the seat is finished before the sit', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const off = (deg: number, turn: number, start: number, ...before: object[]) => {
      const actions = [...before, { clip: 'turn', start: turn, target: at(deg, 2, 1.4) }, { clip: 'sit', start, target: at(deg + 180, 0.42, 0.47) }];
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 10, actions: actions as never });
      const name = `turn to ${deg}° at ${turn} s, sit at ${start} s, ${before.length} before`;
      expect(
        plan.issues.filter((i) => i.code !== 'turn-slow'),
        name,
      ).toEqual([]);
      expect(
        plan.stances.filter((x) => x.kind === 'seated' && x.hs > 0),
        name,
      ).toEqual([]);
      return Math.abs((rootAt(plan, start + 3).heading * 180) / Math.PI - deg);
    };
    const look = { clip: 'examine', start: 0.8, end: 3, target: at(30, 1.3, 1.3) };
    for (const sign of [1, -1]) {
      const seen = { ...look, target: at(30 * sign, 1.3, 1.3) };
      for (const [deg, needs, needsAfter] of [
        [60, 1.5, 1],
        [75, 1.5, 1],
        [90, 2, 1],
        [150, 3.5, 3],
      ]) {
        expect(off(sign * deg, 1, 1 + needs), `${sign * deg}°`).toBeLessThan(7);
        expect(off(sign * deg, 3, 3 + needsAfter, seen), `${sign * deg}° after a look`).toBeLessThan(2.5);
      }
      // (one that begins just before the sit has the pause before it as well)
      expect(off(sign * 43, 4, 4.3, seen)).toBeLessThan(1);
    }
  });

  // regression: a figure whose own heading is not that of the seat went home in the pause before a sit, so it turned away from the seat that it already
  // had its back to, stepped back in front of it and sat down late and askew, or the sit was refused
  it('a figure that works at a place and sits down there does not turn away from its seat before', () => {
    const at = (deg: number, far: number, y: number, z = 0): V3 => [far * Math.sin((deg * Math.PI) / 180), y, z + far * Math.cos((deg * Math.PI) / 180)];
    for (const [walked, deg] of [
      [0, 30],
      [0, -49],
      [2, 30],
    ]) {
      const before = walked ? [{ clip: 'walk', start: 0, path: [[0, 0, walked]] }] : [];
      const from = walked ? 2.6 : 1;
      for (const pause of [0, 0.5, 1, 3]) {
        const start = from + 2 + pause;
        for (const [clip, lead, end] of [
          ['type', 0, 4],
          ['type', 0.4, 4],
          ['type', -0.2, 4],
          ['type', -2, 4],
          ['turn', 0, undefined],
          ['none', 0, 0],
        ] as const) {
          const after = clip === 'none' || lead > pause ? [] : [{ clip, start: start - lead, ...(end ? { end: start + end } : {}), target: at(deg, 0.6, 1.05, walked) }];
          const actions = [...before, { clip: 'press', start: from, end: from + 2, target: at(deg, 0.7, 1.15, walked) }, { clip: 'sit', start, target: at(deg + 180, 0.42, 0.47, walked) }, ...after];
          const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 14, actions: actions.sort((a, b) => a.start - b.start) as never });
          const name = `place at ${deg}°, walk of ${walked} m, sit ${pause} s after the work, ${clip} ${lead} s before it`;
          expect(
            plan.issues.filter((i) => i.code !== 'arrival-shift'),
            name,
          ).toEqual([]);
          expect(
            plan.stances.filter((x) => x.kind === 'seated' && x.hs > 0),
            name,
          ).toEqual([]);
          expect(Math.abs((rootAt(plan, start + 3).heading * 180) / Math.PI - deg), name).toBeLessThan(1.5);
        }
      }
    }
    // a `turn` that has the back almost at the seat keeps it when work beside the seat begins just before the sit
    const plan = synthetic({
      height: H,
      at: [0, 0, 0],
      horizon: 10,
      actions: [
        { clip: 'turn', start: 0.5, target: at(-135, 2, 1.4) },
        { clip: 'type', start: 3.1, end: 5.1, target: at(-94, 0.76, 1.1) },
        { clip: 'sit', start: 3.5, target: at(45, 0.42, 0.47) },
      ] as never,
    });
    expect(plan.issues.filter((i) => i.code !== 'turn-slow')).toEqual([]);
    expect(Math.abs((rootAt(plan, 6.5).heading * 180) / Math.PI + 135)).toBeLessThan(5);
  });

  // regression: the pause was measured from the end of the work before the sit, and the sit counted as a posture after which the body goes home, so a
  // figure that got up turned away from its place and stepped back to it for the next work
  it('a figure that sits down at its place, gets up and works on there does not turn away from it', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const degrees = (plan: ReturnType<typeof synthetic>, t: number) => (rootAt(plan, t).heading * 180) / Math.PI;
    for (const deg of [25, 40, -70])
      for (const typed of [false, true])
        for (const gap of [0, 0.3, 0.5, 0.8, 1.1]) {
          const actions = [
            { clip: 'press', start: 1, end: 3, target: at(deg, 0.7, 1.15) },
            { clip: 'sit', start: 3.5, end: 6.5, target: at(deg + 180, 0.42, 0.47) },
            ...(typed ? [{ clip: 'type', start: 3.7, end: 6.3, target: at(deg, 0.62, 1.05) }] : []),
            { clip: 'operate', start: 6.5 + gap, end: 9.5, target: at(deg, 0.7, 1.15) },
          ];
          const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 12, actions: actions as never });
          const name = `place at ${deg}°, works on ${gap} s after getting up${typed ? ', types while seated' : ''}`;
          expect(
            plan.issues.filter((i) => i.code !== 'turn-slow'),
            name,
          ).toEqual([]);
          for (let t = 4.5; t < 9; t += 0.1) expect(Math.abs(degrees(plan, t) - deg), `${name}, at ${t.toFixed(1)} s`).toBeLessThan(1.5);
          expect(
            plan.stances.filter((x) => x.kind === 'turn' && x.hs > 6.4 && x.hs < 9.1),
            name,
          ).toEqual([]);
        }
    // after a longer pause it goes home, as after any other action
    const plan = synthetic({
      height: H,
      at: [0, 0, 0],
      horizon: 12,
      actions: [
        { clip: 'press', start: 1, end: 3, target: at(40, 0.7, 1.15) },
        { clip: 'sit', start: 3.5, end: 6.5, target: at(220, 0.42, 0.47) },
        { clip: 'operate', start: 10, target: at(40, 0.7, 1.15) },
      ] as never,
    });
    expect(Math.abs(degrees(plan, 9.5))).toBeLessThan(5);
    expect(Math.abs(degrees(plan, 11.8) - 40)).toBeLessThan(1.5);
  });

  // regression: of the own heading and the last work the one a little nearer to the seat counted, and the character sat down facing that, up to 25° askew
  it('a figure whose seat is beside what it faced turns its back to the seat, not to the last work', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const askew = (work: V3, seat: V3) => {
      const actions = [
        { clip: 'press', start: 1, end: 3, target: work },
        { clip: 'sit', start: 4, target: seat },
      ];
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 9, actions: actions as never });
      expect(plan.issues.filter((i) => i.code !== 'turn-slow')).toEqual([]);
      const off = (rootAt(plan, 7).heading * 180) / Math.PI - (Math.atan2(-seat[0], -seat[2]) * 180) / Math.PI;
      return Math.abs(((off + 540) % 360) - 180);
    };
    // the chair stands almost behind its own heading, 0.1 m to the side
    expect(askew([0.275, 1.1, 0.589], [-0.1, 0.47, -0.42])).toBeLessThan(15);
    // the chair stands 20 to 28° beside the axis of the work
    for (const [work, seat] of [
      [60, 40],
      [70, 45],
      [-152, -124],
    ])
      expect(askew(at(work, 0.7, 1.15), at(seat + 180, 0.42, 0.47)), `work at ${work}°, seat for ${seat}°`).toBeLessThan(8);
  });

  // regression: what the character faces depends on when it sits down, but later starts were tried with what it faces when it sits at the authored one
  it('a refused sit names the first start that works, whatever begins with it', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    let [named, soon] = [0, 0];
    for (const side of [70, 90, 120])
      for (const deg of [30, 60, -60])
        for (const [sit, lag] of [
          [3.5, 0],
          [3.2, 0.3],
        ]) {
          const refused = (start: number) => {
            const work = { clip: 'type', start: sit + lag, end: sit + lag + 4, target: at(deg, 0.7, 1.1) };
            const actions = [{ clip: 'examine', start: 1, end: 3, target: at(side, 1.4, 1.3) }, { clip: 'sit', start, target: [0, 0.47, -0.42] }, work];
            const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 14, actions: actions.sort((x, y) => (x.start as number) - (y.start as number)) as never });
            return plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0];
          };
          const why = refused(sit);
          if (!why) continue;
          const [, first, more, upTo] = /start the sit at (\d+\.\d\d)s(?:( or later)| or up to (0\.\d) s later)?$/.exec(why) ?? [];
          expect(first, why).toBeDefined();
          named++;
          if (Number(first) - sit < 1) soon++;
          for (let n = Math.round(sit * 10) + 1; n < Math.round(Number(first) * 10); n++) expect(refused(n / 10), `${why}, at ${n / 10}`).toBeDefined();
          for (const later of [0, more ? 1 : Number(upTo ?? 0)]) expect(refused(Math.round((Number(first) + later) * 10) / 10), `${why}, ${later} s later`).toBeUndefined();
        }
    expect(named).toBeGreaterThan(8);
    expect(soon).toBeGreaterThan(4);
  });

  it('a figure that stands over its seat turns back to its own heading before it sits down', () => {
    const at = (deg: number): V3 => [1.5 * Math.sin((deg * Math.PI) / 180), 1.3, 1.5 * Math.cos((deg * Math.PI) / 180)];
    const degrees = (plan: ReturnType<typeof synthetic>, t: number) => (rootAt(plan, t).heading * 180) / Math.PI;
    for (const deg of [40, 60, -90, 120])
      for (const pause of [1, 2.5]) {
        const actions = [
          { clip: 'stare', start: 1, end: 3, target: at(deg) },
          { clip: 'sit', start: 3 + pause, target: [0, 0.47, 0] },
        ];
        const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 10, actions: actions as never });
        const name = `looked at ${deg}°, sits down ${pause} s later`;
        expect(
          plan.issues.map((i) => i.code).filter((c) => c !== 'turn-slow'),
          name,
        ).toEqual([]);
        expect(Math.abs(degrees(plan, 9)), name).toBeLessThan(1);
      }
  });

  it('a figure over its seat that has no time to turn back is refused, with the first start that works', () => {
    const at = (deg: number): V3 => [1.5 * Math.sin((deg * Math.PI) / 180), 1.3, 1.5 * Math.cos((deg * Math.PI) / 180)];
    const plan = (deg: number, start: number) => {
      const actions = [
        { clip: 'stare', start: 1, end: 4, target: at(deg) },
        { clip: 'sit', start, target: [0, 0.47, 0] },
      ];
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 12, actions: actions as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], off: Math.abs((rootAt(plan, 11).heading * 180) / Math.PI) };
    };
    for (const deg of [90, -120, 150]) {
      const { why } = plan(deg, 4.2);
      expect(why).toMatch(/on the floor point under the seat and still has \d+° to turn: it has not turned back yet .* start the sit at \d+\.\d\ds or later$/);
      const first = Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]);
      expect(first).toBeLessThan(7);
      for (const start of [first, first + 0.5, first + 1]) {
        const later = plan(deg, Math.round(start * 10) / 10);
        expect(later.why, `${deg}° at ${start}`).toBeUndefined();
        expect(later.off, `${deg}° at ${start}`).toBeLessThan(28.5);
      }
    }
    // (what it faces as it sits down may be set by a `turn` without an end, and it needs its time as well)
    const turned = (start: number) => {
      const actions = [
        { clip: 'turn', start: 1, target: at(120) },
        { clip: 'sit', start, target: [0, 0.47, 0] },
      ];
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 9, actions: actions as never });
      return { codes: plan.issues.map((i) => i.code).filter((c) => c !== 'turn-slow'), heading: (rootAt(plan, 8).heading * 180) / Math.PI };
    };
    expect(turned(4.5).codes).toEqual([]);
    expect(turned(4.5).heading).toBeCloseTo(120, 0);
    expect(turned(2).codes).toEqual(['sit-room']);
  });

  it('what begins as a figure sits down over its seat does not decide whether it has turned back', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const plan = (actions: { clip: string; start: number; end?: number; target: V3 }[]) => {
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 14, actions: [...actions].sort((x, y) => x.start - y.start) as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], heading: (rootAt(plan, 13).heading * 180) / Math.PI };
    };
    /** degrees between two headings, the shorter way */
    const off = (a: number, b = 0) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    // it faces what a `turn` without an end told it to: it sits down so, whatever its hands take up then and shortly before
    for (const [turn, sit] of [
      [60, 3],
      [-90, 3.5],
      [120, 4],
    ])
      for (const beside of [30, 55, -50])
        for (const lead of [0.5, 0.4, 0.2, 0, -0.1]) {
          const { why, heading } = plan([
            { clip: 'turn', start: 1, target: at(turn, 2, 1.4) },
            { clip: 'sit', start: sit, target: [0, 0.47, 0] },
            { clip: 'press', start: Math.round((sit - lead) * 10) / 10, end: sit + 3, target: at(turn + beside, 0.7, 1.1) },
          ]);
          const name = `turned to ${turn}°, a key ${beside}° from there ${lead} s before the sit`;
          expect(why, name).toBeUndefined();
          expect(off(heading, turn), name).toBeLessThan(28.5);
        }
    // it still faces what it looked at: a key to the side does not make that the way the chair looks, neither at its start nor at the one that is named
    for (const [side, key] of [
      [90, 60],
      [-90, -65],
      [120, 100],
      [120, -63],
    ]) {
      const sitAt = (start: number) =>
        plan([
          { clip: 'stare', start: 1, end: 4, target: at(side, 2, 1.4) },
          { clip: 'sit', start, target: [0, 0.47, 0] },
          { clip: 'press', start: 4.2, end: 7, target: at(key, 0.7, 1.1) },
        ]);
      const name = `looked at ${side}°, a key at ${key}°`;
      const first = Number(/has not turned back yet .* start the sit at (\d+\.\d\d)s/.exec(sitAt(4.2).why ?? '')?.[1]);
      expect(first, name).toBeGreaterThan(4.2);
      expect(sitAt(first).why, name).toBeUndefined();
      expect(off(sitAt(first).heading), name).toBeLessThan(28.5);
    }
  });

  // regression: over the seat the own heading would do as well as what a `turn` asked for: 0.4 to 0.9 s after the turn began the figure sat down up to 162° off
  // it, often without a word, and one that then faced something else sat facing that
  it('a `turn` that goes on through a sit over the seat says which way the figure sits, however shortly before it began', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const off = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    const plan =
      (seat: V3, ...actions: { clip: string; start: number; end?: number; target: V3 }[]) =>
      (start: number) => {
        const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 14, actions: [...actions, { clip: 'sit', start, target: seat }].sort((x, y) => x.start - y.start) as never });
        return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], heading: (rootAt(plan, 13).heading * 180) / Math.PI };
      };
    // (so near to the floor point under the seat its place says nothing either)
    for (const seat of [[0, 0.47, 0] as V3, [0, 0.47, -0.15] as V3])
      for (const deg of [seat[2] ? 60 : 180, 120, -90])
        for (const lead of [0.1, 0.4, 0.6, 0.9]) {
          const sitAt = plan(seat, { clip: 'turn', start: 1, target: at(deg, 2, 1.4) });
          const name = `turn to ${deg}° ${lead} s before the sit on ${seat[2]}`;
          const { why } = sitAt(1 + lead);
          expect(why, name).toMatch(
            /^sit at 1\.\ds: the character stands (?:on|0\.15 m from) the floor point under the seat and still has \d+° to turn: it has not come round to the `turn` at 1s yet; start the sit at \d\.\d0s or later$/,
          );
          const first = sitAt(Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]));
          expect(first.why, name).toBeUndefined();
          expect(off(first.heading, deg), name).toBeLessThan(28.5);
        }
    // the figure faces something else as it sits down: that is not where the chair looks
    const beside = plan([0, 0.47, 0], { clip: 'turn', start: 1, target: at(90, 2, 1.4) }, { clip: 'stare', start: 3, end: 7, target: at(-10, 2, 1.4) });
    const { why } = beside(5);
    expect(why).toMatch(/still has \d+° to turn: the `stare` at 3s goes on through the sit and turns it away; start the sit at \d\.\d0s$/);
    const first = beside(Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]));
    expect(first.why).toBeUndefined();
    expect(off(first.heading, 90)).toBeLessThan(28.5);
  });

  // regression: work beside the chair that began 0.45 to 1 s before the sit and went on through it turned the figure, which sat down up to 20° askew or was
  // refused, although it sits facing its own way when the same work begins with the sit
  it('what the hands take up in the last 1.2 s before a sit leaves the figure as it sits', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const off = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    type Act = { clip: string; start: number; end?: number; target: V3 };
    const sits = (seat: V3, start: number, ...before: Act[]) => {
      const actions = [...before, { clip: 'sit', start, target: seat }].sort((x, y) => x.start - y.start);
      const plan = synthetic({ figure: characters['operator-ops11'], at: [0, 0, 0], horizon: 12, actions: actions as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail), heading: (rootAt(plan, start + 1.5).heading * 180) / Math.PI };
    };
    const [over, front]: V3[] = [[0, 0.47, 0], at(180, 0.42, 0.47)];
    for (const beside of [50, -75, 150])
      for (const lead of [0.45, 0.6, 0.8, 1, 1.2]) {
        const name = `work at ${beside}° from ${lead} s before the sit on`;
        const start = Math.round((3 + lead) * 100) / 100;
        const work: Act = { clip: 'type', start: 3, target: at(beside, 0.7, 1.1), ...(beside > 100 ? {} : { end: 7 }) };
        for (const seat of [over, front]) {
          const { why, heading } = sits(seat, start, work);
          expect(why, name).toEqual([]);
          expect(off(heading, 0), name).toBeLessThan(0.5);
        }
        // turned to its chair's side by a `turn`, it stays so
        const turned = sits(over, start, { clip: 'turn', start: 0.5, target: at(-60, 2, 1.4) }, work);
        expect(turned.why, name).toEqual([]);
        expect(off(turned.heading, -60), name).toBeLessThan(1.5);
      }
    // what brings it nearer to its seat may use the time that there is: the chair stands at 180° from 90°, the key is at 80°
    const nearer = sits(at(270, 0.42, 0.47), 3.5, { clip: 'press', start: 2.5, end: 6, target: at(80, 0.7, 1.1) });
    const without = sits(at(270, 0.42, 0.47), 3.5);
    expect(without.why.join()).toMatch(/with its back 90° off it/);
    expect(nearer.why.join()).toMatch(/with its back [2-7]\d° off it/);
    // so does what brings it back from something that is over too late for the turn back
    const back = sits(over, 4.7, { clip: 'examine', start: 3.5, end: 4.7, target: at(65, 1.8, 1.4) }, { clip: 'stare', start: 3.8, end: 7.8, target: at(0, 1.8, 1.4) });
    expect(back.why).toEqual([]);
    expect(off(back.heading, 0)).toBeLessThan(0.5);
    // begun on the chair, it counts from the moment at which the figure is up, not from its start
    const again = sits(front, 6.8, { clip: 'sit', start: 1, end: 6, target: front } as Act, { clip: 'type', start: 4, target: at(60, 0.7, 1.1) });
    expect(again.why).toEqual([]);
    expect(off(again.heading, 0)).toBeLessThan(0.5);
  });

  // regression: the start that was named for the second of two sits on one chair lay inside the first one, where the two are one sit
  it('a refused sit names no start before the sit that comes before it is over', () => {
    const [chair, away]: V3[] = [
      [0, 0.47, -0.42],
      [-0.6, 1.1, -0.36],
    ];
    const actions = [
      { clip: 'reach', start: 1, target: away },
      { clip: 'sit', start: 4.1, end: 8.1, target: chair },
      { clip: 'type', start: 4.6, end: 7.1, target: [-0.1, 1.1, 0.69] },
      { clip: 'sit', start: 8.9, target: chair },
    ];
    const plan = synthetic({ figure: characters['mira-solberg'], at: [0, 0, 0], horizon: 14, actions: actions as never });
    const second = plan.issues.filter((i) => i.code === 'sit-room' && i.t === 8.9).map((i) => i.detail);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatch(/the `reach` at 1s goes on through the sit and turns it away; end that earlier/);
    expect(second[0]).not.toMatch(/start the sit at/);
  });

  // regression: a sit that no later start mends, as something without an end begins with it and then turns the figure away, was refused with "leave it more
  // time", and one that something held away with nothing but the advice to end that
  it('a refused sit names the nearest start that works: with what begins with it, before what holds the figure away, or with a later end', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const sits = (...actions: { clip: string; start: number; end?: number; target: V3 }[]) => {
      const plan = synthetic({ figure: characters['operator-ops11'], at: [0, 0, 0], horizon: 14, actions: actions.sort((x, y) => x.start - y.start) as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail), heading: (rootAt(plan, 13).heading * 180) / Math.PI };
    };
    const over: V3 = [0, 0.47, 0];
    for (const key of [35, 90, -60]) {
      const scene = (by: number) =>
        sits({ clip: 'stare', start: 1, end: 4, target: [1.73, 1.4, -1] }, { clip: 'sit', start: 4.3 + by, target: over }, { clip: 'type', start: 4.3 + by, target: at(key, 0.6, 1.05) });
      const [why] = scene(0).why;
      expect(why).toMatch(/it has not turned back yet from the `stare` at 1s; start the sit at \d\.\d0s or later, and move the `type` at 4\.3s by as much$/);
      const first = scene(Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]) - 4.3);
      expect(first.why).toEqual([]);
      expect(Math.abs(first.heading)).toBeLessThan(28.5);
    }
    // work beside the chair that goes on through the sit: it sits down before that has turned it, however late the sit is written
    for (const seat of [over, at(180, 0.42, 0.47)]) {
      const before = seat === over ? [{ clip: 'turn', start: 0.5, target: at(0, 2, 1.4) }] : [];
      const scene = (start: number) => sits(...before, { clip: 'type', start: 3, target: at(60, 0.7, 1.1) }, { clip: 'sit', start, target: seat });
      const [why] = scene(6).why;
      expect(why).toMatch(/the `type` at 3s goes on through the sit and turns it away; start the sit at \d\.\d0s$/);
      const sooner = scene(Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]));
      expect(sooner.why).toEqual([]);
      expect(Math.abs(sooner.heading)).toBeLessThan(28.5);
    }
    // on the seat again soon after it got up from it, turned since
    const again = (start: number, end: number) =>
      sits({ clip: 'sit', start: 0, end: 2, target: over }, { clip: 'turn', start: 1.5, target: at(180, 2, 1.4) }, { clip: 'sit', start, end, target: over });
    const [why] = again(2.6, 5).why;
    expect(why).toMatch(/it has not come round to the `turn` at 1\.5s yet; start the sit at \d\.\d0s or later, and let it last at least \d\.\d\d s$/);
    const [start, lasts] = [.../start the sit at (\d+\.\d\d)s .* at least (\d+\.\d\d) s/.exec(why)!].slice(1).map(Number);
    expect(again(start, start + lasts).why).toEqual([]);
    expect(again(start, start + lasts - 0.05).why).toHaveLength(1);
  });

  /** what a figure over its seat, or in front of it, is told about its last sit, and which way it faces at the end */
  const told = (who: string, horizon: number, ...actions: { clip: string; start: number; end?: number; target: V3 }[]) => {
    const plan = synthetic({ figure: characters[who], at: [0, 0, 0], horizon, actions: [...actions].sort((x, y) => x.start - y.start) as never });
    const last = Math.max(...actions.filter((a) => a.clip === 'sit').map((a) => a.start));
    const at = Math.min((actions.find((a) => a.clip === 'sit' && a.start === last)!.end ?? Infinity) - 0.6, last + 2);
    return { why: plan.issues.filter((i) => i.code === 'sit-room' && i.t === last).map((i) => i.detail)[0], heading: (rootAt(plan, at).heading * 180) / Math.PI };
  };
  const round = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
  const between = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
  const tenths = (t: number) => Math.round(t * 10) / 10;

  // regression: a chair less than 28° askew that lies more than 0.2 m beside the figure was refused with "leave it more time before the sit", however late
  // the sit was: the figure stood as it was going to stand
  it('a chair a little askew behind a figure that nothing turns to it: the message asks for the place or a `turn`, not for time', () => {
    for (const [far, askew] of [
      [0.47, 26],
      [0.5, 25],
      [0.55, -23],
    ]) {
      const chair = { clip: 'sit', target: round(180 + askew, far, 0.45) };
      for (const start of [2, 10])
        expect(told('teodor-vance', 14, { ...chair, start }).why).toMatch(
          /with its back 2\d° off it; let it stand \(its `at`\) 0\.44 m in front of the seat .*, and turn its back to the seat before it sits/,
        );
      expect(told('teodor-vance', 14, { ...chair, start: 4 }, { clip: 'turn', start: 1, target: round(askew, 2, 1.4) }).why).toBeUndefined();
      // work that holds it so is what has to end, and then the figure turns its back to the chair
      const work = { clip: 'type', start: 0.5, target: round(0, 0.7, 1.1) };
      expect(told('teodor-vance', 14, { ...chair, start: 6 }, work).why).toMatch(
        /the `type` at 0\.5s goes on through the sit and turns it away; end that earlier, so that it has the time to turn its back/,
      );
      expect(told('teodor-vance', 14, { ...chair, start: 6 }, { ...work, end: 4 }).why).toBeUndefined();
    }
    // a `turn` to the chair that comes too late for the sit: the start that gives it its time
    const late = (start: number) => told('teodor-vance', 14, { clip: 'sit', start, target: round(90, 0.42, 0.45) }, { clip: 'turn', start: 5, target: round(-90, 2, 1.4) });
    const { why } = late(4);
    expect(why).toMatch(/with its back 90° off it; start the sit at \d\.\d0s or later$/);
    const first = late(Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]));
    expect(first.why).toBeUndefined();
    expect(between(first.heading, -90)).toBeLessThan(28.5);
  });

  // regression: before a second sit too short to step away from the chair first the figure does not turn, and it was told to leave more time before the sit
  it('a second sit that is too short for the figure to turn before it is told how long it has to last', () => {
    const chair: V3 = [0, 0.47, 0];
    const again = (start: number, end: number) =>
      told('operator-ops11', 18, { clip: 'sit', start: 1, end: 4, target: chair }, { clip: 'turn', start: 4.2, target: round(90, 2, 1.4) }, { clip: 'sit', start, end, target: chair });
    for (const start of [7, 10, 13]) {
      const { why } = again(start, start + 2);
      expect(why).toMatch(/it has not come round to the `turn` at 4\.2s yet; let it last at least 2\.\d\d s: before a shorter one its feet wait in front of the seat, and it does not turn$/);
      const lasts = Number(/at least (\d\.\d\d) s/.exec(why)![1]);
      expect(again(start, start + lasts - 0.02).why).toBeDefined();
      for (const longer of [0, 0.5, 2]) {
        const now = again(start, start + lasts + longer);
        expect(now.why).toBeUndefined();
        expect(between(now.heading, 90)).toBeLessThan(28.5);
      }
    }
  });

  // regression: the later starts that a message named were tried with the whole sit moved; with the end where it was written they were refused again
  it('a refused sit names the time that it has to last where its end is too early for one of the starts that are named', () => {
    const sit = (start: number, end?: number) =>
      told('operator-ops11', 14, { clip: 'stare', start: 1, end: 4, target: round(120, 1.8, 1.4) }, { clip: 'sit', start, ...(end === undefined ? {} : { end }), target: [0, 0.47, 0] });
    expect(sit(4.3).why).toMatch(/start the sit at 5\.80s or later$/);
    expect(sit(4.3, 9.5).why).toMatch(/start the sit at 5\.80s or later$/);
    for (const later of [0, 0.5, 1]) expect(sit(tenths(5.8 + later), 9.5).why).toBeUndefined();
    // (the first one works with its end as it is, the last one does not)
    for (const end of [8, 8.6]) {
      const { why } = sit(4.3, end);
      expect(why).toMatch(/it has not turned back yet from the `stare` at 1s; start the sit at 5\.80s or later, and let it last at least 2\.\d\d s$/);
      const lasts = Number(/at least (\d\.\d\d) s/.exec(why)![1]);
      for (const later of [0, 0.5, 1]) expect(sit(tenths(5.8 + later), Math.max(end, tenths(5.8 + later) + lasts)).why).toBeUndefined();
    }
    expect(sit(5.8, 8.6).why).toBeUndefined();
    expect(sit(6.8, 8.6).why).toMatch(/let it end at/);
    // (one that is too short wherever it is moved to, with an earlier start: half a metre in front of the seat the feet have to step)
    const front = (start: number, end: number) => told('operator-ops11', 14, { clip: 'examine', start: 3, target: round(120, 1.6, 1.4) }, { clip: 'sit', start, end, target: round(180, 0.55, 0.45) });
    expect(front(5, 9).why).toMatch(/the `examine` at 3s goes on through the sit and turns it away; start the sit at 4\.\d0s$/);
    const short = front(5, 7).why!;
    const [to, long] = /start the sit at (4\.\d0)s, and let it last at least (2\.\d\d) s$/.exec(short)?.slice(1).map(Number) ?? [NaN, NaN];
    expect(to, short).not.toBeNaN();
    expect(front(to, 7).why).toBeUndefined();
    expect(front(to, to + 2).why).toMatch(/let it end at/);
    expect(front(to, to + long).why).toBeUndefined();
    // (at the first start the figure can sit down as it stands, a later one needs steps: the length that is named holds for each of them)
    const beside = (start: number, end: number) =>
      told('operator-ops11', 14, { clip: 'stare', start: 1, end: 3.4, target: round(80, 1.4, 1.4) }, { clip: 'sit', start, end, target: round(150, 0.3, 0.45) });
    const { why } = beside(2.2, 3.6);
    const [first, least] = /start the sit at (\d\.\d0)s or later, and let it last at least (\d\.\d\d) s$/.exec(why!)?.slice(1).map(Number) ?? [NaN, NaN];
    expect(first, why).not.toBeNaN();
    expect(beside(first, first + 1.45).why).toBeUndefined();
    expect(beside(tenths(first + 0.5), tenths(first + 0.5) + 1.45).why).toMatch(/let it end at/);
    for (const later of [0, 0.5, 1]) expect(beside(tenths(first + later), tenths(first + later) + least).why).toBeUndefined();
  });

  // regression: of two things done at one place, which are one thing to the body, the first one was named, although it was over long before the sit
  it('a refused sit names the action that was over last', () => {
    const at = round(90, 2, 1.5);
    const sit = (first: number, then: number) =>
      told('operator-ops11', 12, { clip: 'stare', start: 1, end: first, target: at }, { clip: 'press', start: 3, end: then, target: at }, { clip: 'sit', start: 5.1, target: [0, 0.45, 0] });
    expect(sit(3, 5).why).toMatch(/it has not turned back yet from the `press` at 3s; start the sit at/);
    expect(sit(1.5, 5).why).toMatch(/it has not turned back yet from the `press` at 3s; start the sit at/);
    expect(sit(3, 3.6).why).toBeUndefined();
    // (the one that began first may be over last)
    expect(sit(5, 4).why).toMatch(/it has not turned back yet from the `stare` at 1s; start the sit at/);
  });

  it('a refused sit says for how much later than the first start it works too, and what has to move with it from before the sit', () => {
    const sits = (start: number) =>
      told(
        'teodor-vance',
        14,
        { clip: 'stare', start: 0, end: 3, target: [1.154, 1.2, -0.328] },
        { clip: 'type', start: 0.8, target: [-1.192, 1.2, -0.138] },
        { clip: 'sit', start, target: [0.012, 0.46, 0] },
      );
    // (0.1 s later the `type` has begun more than 1.2 s before the sit, and says its way instead)
    expect(sits(1.4).why).toMatch(/it has not come round to the `stare` at 0s yet; start the sit at 2\.00s$/);
    expect(sits(2).why).toBeUndefined();
    expect(sits(2.1).why).toBeDefined();
    const keys = (start: number, key: number) =>
      told(
        'security-sec02',
        14,
        { clip: 'stare', start: 1, end: 4, target: round(120, 2, 1.4) },
        { clip: 'press', start: key, target: round(-80, 0.7, 1.1) },
        { clip: 'sit', start, target: [0, 0.47, 0] },
      );
    const { why } = keys(4.3, 3.8);
    expect(why).toMatch(/it has not turned back yet from the `stare` at 1s; start the sit at \d\.\d0s or later, and move the `press` at 3\.8s by as much$/);
    const by = Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]) - 4.3;
    for (const later of [0, 0.5, 1]) {
      const now = keys(tenths(4.3 + by + later), tenths(3.8 + by + later));
      expect(now.why).toBeUndefined();
      expect(between(now.heading, 0)).toBeLessThan(28.5);
    }
  });

  it('the later starts that a refused sit names after a walk work with the last steps that the walk has then', () => {
    // (at rest at 7.46 s; its last steps turn to the `examine` when the sit begins later, and not when it begins at 6 s)
    const sit = (start: number, end: number) => {
      const actions = [
        { clip: 'walk', start: 0.6, speed: 0.677, path: [[2.871, 0, -1.072]] },
        { clip: 'examine', start: 3.7, target: [1.145, 1.4, -1.398] },
        { clip: 'sit', start, end, target: [2.683, 0.43, -0.672] },
      ];
      return synthetic({ figure: characters['mira-solberg'], at: [0, 0, 0], horizon: 20, actions: actions as never }).issues.find((i) => i.code === 'sit-room')?.detail;
    };
    const why = sit(6, 8);
    const named = /start the sit at (\d\.\d\d)s or up to (\d\.\d) s later, and let it last at least (\d\.\d\d) s$/.exec(why ?? '');
    expect(named, why).not.toBeNull();
    const [first, more, lasts] = named!.slice(1).map(Number);
    for (let n = 0; n <= Math.round(more * 10); n++) expect(sit(tenths(first + n / 10), tenths(first + n / 10) + lasts), `${why}: +${n / 10}`).toBeUndefined();
    expect(sit(tenths(first + more + 0.1), tenths(first + more + 0.1) + lasts)).toMatch(/the `examine` at 3\.7s goes on through the sit and turns it away/);
  });

  it('a refused sit is not asked for more time alone where something turns the figure away from its seat then', () => {
    const turn = { clip: 'turn', start: 1, target: round(90, 2, 1.4) };
    // in front of the seat: what turns the figure to it is over too soon
    const front = (start: number, end?: number) =>
      told('operator-ops11', 14, turn, { clip: 'examine', start: 1.5, ...(end === undefined ? {} : { end }), target: round(180, 1.5, 1.4) }, { clip: 'sit', start, target: round(0, 0.42, 0.45) });
    expect(front(2, 2.6).why).toMatch(/it has not come round to the `examine` at 1\.5s yet; leave the end of the `examine` at 1\.5s out, and leave it more time before the sit$/);
    expect(front(5).why).toBeUndefined();
    // over it: the `press` that began with the `turn` counts again when the `examine` is over
    const above = (start: number, end?: number, from = 0.5) =>
      told(
        'operator-ops11',
        14,
        { ...turn, start: 0.5, target: round(180, 2, 1.4) },
        { clip: 'press', start: from, ...(end === undefined ? {} : { end }), target: round(-60, 1.5, 1.2) },
        { clip: 'examine', start: 1.5, end: 2.6, target: round(170, 1.5, 1.4) },
        { clip: 'sit', start, target: [0, 0.47, 0] },
      );
    expect(above(2).why).toMatch(
      /it has not come round to the `turn` at 0\.5s yet; leave it more time before the sit, and the `press` at 0\.5s, which turns it away by then, an earlier end or a start with the sit$/,
    );
    expect(above(5).why).toMatch(/the `press` at 0\.5s goes on through the sit and turns it away/);
    expect(above(5, 1.8).why).toBeUndefined();
    expect(above(5, undefined, 5).why).toBeUndefined();
  });

  it('what a figure begins during its walk says which way it sits once the body could turn to it for 1.2 s', () => {
    // (at rest at 2.79 s; the body can turn from 0.6 s before that)
    const sit = (start: number) => {
      const actions = [
        { clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 2]] },
        { clip: 'type', start: 1, target: [0.7, 1.1, 2] },
        { clip: 'sit', start, target: [0, 0.47, 2] },
      ];
      const plan = synthetic({ figure: characters['operator-ops11'], at: [0, 0, 0], horizon: 9, actions: actions as never });
      expect(plan.issues.map((i) => i.code)).not.toContain('sit-room');
      return (rootAt(plan, 8).heading * 180) / Math.PI;
    };
    for (const start of [3, 3.3]) expect(between(sit(start), 0), `sit at ${start}`).toBeLessThan(0.5);
    for (const start of [3.5, 5]) expect(between(sit(start), 90), `sit at ${start}`).toBeLessThan(28.5);
  });

  it('what is over as the figure sits down turns it when it begins more than 0.4 s before the sit, and not when it begins later', () => {
    const facing = (lead: number, end: number) => {
      const key = { clip: 'reach', start: Math.round((4 - lead) * 100) / 100, end, target: round(60, 0.7, 1.1) };
      const plan = synthetic({ figure: characters['jonah-okafor'], at: [0, 0, 0], horizon: 8, actions: [key, { clip: 'sit', start: 4, target: round(180, 0.42, 0.47) }] as never });
      return Math.max(...Array.from({ length: 80 }, (_, k) => (Math.abs(rootAt(plan, k / 10).heading) * 180) / Math.PI));
    };
    for (const end of [4.1, 4.35]) expect(facing(1.1, end), `until ${end}`).toBeGreaterThan(5);
    for (const [lead, end] of [
      [1.1, 6],
      [0.35, 4.3],
    ])
      expect(facing(lead, end), `from ${lead} s before until ${end}`).toBeLessThan(0.1);
  });

  // regression: a `turn` to the place that a look has just had is one thing with it for the body, and took over the end of the look with that: over by the
  // sit, it did not say which way the figure sits, and the press after it had the sit refused
  it('a `turn` to the place that a look has just had goes on when the look is over', () => {
    const DEG = Math.PI / 180;
    const off = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    for (const deg of [60, 90]) {
      const target: V3 = [2 * Math.sin(deg * DEG), 1.4, 2 * Math.cos(deg * DEG)];
      const press = { clip: 'press', start: 4.4, end: 8, target: [0.4, 1.1, -0.57] };
      const sit = (seat: V3, ...before: object[]) => {
        const plan = synthetic({ figure: characters['operator-ops11'], horizon: 11.5, actions: [...before, { clip: 'sit', start: 5, target: seat }] as never });
        return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], heading: rootAt(plan, 7).heading / DEG };
      };
      const both = [
        { clip: 'stare', start: 1, end: 3.4, target },
        { clip: 'turn', start: 3, target },
      ];
      const alone = sit([0, 0.47, 0], { clip: 'turn', start: 1, target }, press);
      const over = sit([0, 0.47, 0], ...both, press);
      expect(over.why).toBeUndefined();
      expect(off(over.heading, deg)).toBeLessThan(28.5);
      expect(off(over.heading, alone.heading)).toBeLessThan(0.5);
      // in front of a seat it is the `turn` that is named
      expect(sit([0, 0.47, -0.42], ...both).why).toMatch(/`turn` at 3s goes on through the sit and turns it away/);
    }
  });

  // regression: a sit that is written for before its walk comes to rest was judged at that time, at which the body could face nothing yet: a `turn` that
  // waited for the end of the walk was not known, and no start was named, or a figure that had turned as asked was refused
  it('a sit that is written for before the walk ends is judged as the figure stands, by what was asked of it until then', () => {
    const DEG = Math.PI / 180;
    const off = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    const plan = (who: string, actions: object[]) => {
      const plan = synthetic({ figure: characters[who], at: [0, 0, 0], horizon: 14, actions: actions as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], heading: rootAt(plan, 13.9).heading / DEG };
    };
    const work = [
      { clip: 'walk', start: 0.3, speed: 0.979, path: [[0, 0, 2.1]] },
      { clip: 'turn', start: 2.2, target: [0, 1.4, 0.1] },
      { clip: 'operate', start: 2.6, end: 5.6, target: [0.16, 1.05, 1.52] },
    ];
    const { why } = plan('security-sec02', [...work, { clip: 'sit', start: 2.6, end: 7.6, target: [0, 0.47, 2.1] }]);
    expect(why).toMatch(/still has \d+° to turn: it has not come round to the `turn` at 2\.2s yet; start the sit at \d\.\d0s or later, and let it last at least \d\.\d\d s$/);
    const [start, lasts] = [.../start the sit at (\d+\.\d\d)s .* at least (\d+\.\d\d) s/.exec(why)!].slice(1).map(Number);
    const first = plan('security-sec02', [...work, { clip: 'sit', start, end: start + lasts, target: [0, 0.47, 2.1] }]);
    expect(first.why).toBeUndefined();
    expect(off(first.heading, 180)).toBeLessThan(28.5);
    // the closing steps of the walk have made most of the turn when the figure stands; both are written for before that
    const seated = plan('teodor-vance', [
      { clip: 'walk', start: 0.3, speed: 0.9 / characters['teodor-vance'].gait, path: [[0, 0, 2]] },
      { clip: 'turn', start: 2.3, target: [2 * Math.sin(50 * DEG), 1.4, 2 + 2 * Math.cos(50 * DEG)] },
      { clip: 'sit', start: 2.3, target: [0, 0.47, 2] },
    ]);
    expect(seated.why).toBeUndefined();
    expect(off(seated.heading, 50)).toBeLessThan(28.5);
  });

  // regression: a walk turns with its last steps to what counts then, and what begins shortly before a sit does not. So it ends otherwise when the sit
  // begins later, and the start that was named, looked for from the end of the walk as it was, was refused again
  it('the start that a refused sit names works with the walk before it too', () => {
    const DEG = Math.PI / 180;
    const off = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    const plan = (who: string, actions: { clip: string; start: number }[]) => {
      const plan = synthetic({ figure: characters[who], at: [0, 0, 0], horizon: 18, actions: [...actions].sort((a, b) => a.start - b.start) as never });
      return { why: plan.issues.filter((i) => i.code === 'sit-room').map((i) => i.detail)[0], heading: rootAt(plan, 17.9).heading / DEG };
    };
    const seat: V3 = [-2.808, 0.47, 0.002];
    const scenes = [
      {
        who: 'security-sec02',
        way: Math.atan2(-2.39 - seat[0], -0.042 - seat[2]) / DEG,
        sit: { clip: 'sit', start: 3.37, target: seat },
        others: [
          { clip: 'walk', start: 0.3, speed: 1.186, path: [[-2.39, 0, -0.042]] },
          { clip: 'type', start: 3.57, end: 4.57, target: [-2.5, 1.1, 0.649] },
        ],
      },
      {
        who: 'teodor-vance',
        way: Math.atan2(1.273, 0.027 - 1.3) / DEG,
        sit: { clip: 'sit', start: 2.9, target: [0, 0.47, 1.25] },
        others: [
          { clip: 'walk', start: 0.6, speed: 1.353, path: [[0, 0, 1.3]] },
          { clip: 'turn', start: 2, target: [1.273, 1.4, 0.027] },
          { clip: 'press', start: 2.5, end: 5, target: [0.45, 1.1, 1.836] },
          { clip: 'operate', start: 5.3, end: 7.8, target: [-0.629, 1.1, 0.993] },
        ],
      },
    ];
    for (const { who, way, sit, others } of scenes) {
      const { why } = plan(who, [...others, sit]);
      expect(why, who).toMatch(/start the sit at \d+\.\d0s or later$/);
      const to = Number(/start the sit at (\d+\.\d\d)s/.exec(why)![1]);
      for (const later of [0, 0.5, 1]) {
        const now = plan(who, [...others, { ...sit, start: to + later }]);
        expect(now.why, who).toBeUndefined();
        expect(off(now.heading, way), who).toBeLessThan(28.5);
      }
    }
  });

  // regression: nearer to the seat than its feet stand when it sits (0.42 m) the 0.2 m by which the seat may be beside it are more than 28°
  it('a figure between the floor point under the seat and the place in front of it sits down within 28° of the seat too', () => {
    const askew = (deg: number) => {
      const seat: V3 = [-0.25 * Math.sin((deg * Math.PI) / 180), 0.47, -0.25 * Math.cos((deg * Math.PI) / 180)];
      return synthetic({ height: H, at: [0, 0, 0], horizon: 6, actions: [{ clip: 'sit', start: 1, target: seat }] as never }).issues.map((i) => i.detail);
    };
    expect(askew(27)).toEqual([]);
    for (const deg of [30, -45])
      expect(askew(deg)).toEqual([expect.stringMatching(/^sit at 1s: the character stands 0\.25 m from the seat with its back \d\d° off it; let it stand .* and turn its back to the seat/)]);
  });

  it('a sit without an end is over when the character walks off', () => {
    const degrees = (plan: ReturnType<typeof synthetic>, t: number) => (rootAt(plan, t).heading * 180) / Math.PI;
    const place = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, 2.5 + far * Math.cos((deg * Math.PI) / 180)];
    const plan = (end: { end?: number }, ...later: object[]) =>
      synthetic({ height: H, at: [0, 0, 0], horizon: 14, actions: [{ clip: 'sit', start: 0, ...end, target: [0, 0.47, -0.42] }, { clip: 'walk', start: 3, path: [[0, 0, 2.5]] }, ...later] as never });
    // (works at a place and sits down there; works there twice in a row)
    for (const deg of [40, 60, -80])
      for (const later of [
        [
          { clip: 'operate', start: 6.5, end: 9, target: place(deg, 0.7, 1.15) },
          { clip: 'sit', start: 10, target: place(deg + 180, 0.42, 0.47) },
        ],
        [
          { clip: 'operate', start: 6.5, end: 9, target: place(deg, 0.7, 1.15) },
          { clip: 'press', start: 9.8, end: 12, target: place(deg, 0.7, 1.15) },
        ],
      ]) {
        const [open, written] = [plan({}, ...later), plan({ end: 2.2 }, ...later)];
        const name = `place at ${deg}°, then ${(later[1] as { clip: string }).clip}`;
        expect(
          open.issues.map((i) => i.code).filter((c) => c === 'sit-room'),
          name,
        ).toEqual([]);
        for (let t = 8; t < 11.5; t += 0.25) expect(Math.abs(degrees(open, t) - degrees(written, t)), `${name}, at ${t} s`).toBeLessThan(0.5);
        expect(Math.abs(degrees(open, 11) - deg), name).toBeLessThan(1.5);
      }
  });

  it('a sit without an end is over when the character sits down on another seat', () => {
    const degrees = (plan: ReturnType<typeof synthetic>, t: number) => (rootAt(plan, t).heading * 180) / Math.PI;
    const place: V3 = [0.54, 1.1, 0.45];
    const plan = (end: { end?: number }) =>
      synthetic({
        height: H,
        at: [0, 0, 0],
        horizon: 14,
        actions: [
          { clip: 'sit', start: 0, ...end, target: [0.06, 0.47, -0.42] },
          { clip: 'sit', start: 4.6, end: 7.5, target: [-0.07, 0.47, -0.41] },
          { clip: 'press', start: 8.2, end: 10.2, target: place },
          { clip: 'operate', start: 11, end: 13, target: place },
        ] as never,
      });
    const [open, written] = [plan({}), plan({ end: 4 })];
    expect(open.issues.map((i) => i.code).filter((c) => c === 'sit-room')).toEqual([]);
    for (let t = 9.8; t <= 12.6; t += 0.2) expect(Math.abs(degrees(open, t) - degrees(written, t)), `at ${t.toFixed(1)} s`).toBeLessThan(0.5);
    expect(Math.abs(degrees(open, 10.6) - 50)).toBeLessThan(1.5);
  });

  it('the order in which the actions are written does not matter', () => {
    const at = (deg: number, far: number, y: number): V3 => [far * Math.sin((deg * Math.PI) / 180), y, far * Math.cos((deg * Math.PI) / 180)];
    const actions = [
      { clip: 'press', start: 0.5, end: 2, target: at(40, 0.7, 1.1) },
      { clip: 'sit', start: 3.5, end: 6, target: at(205, 0.42, 0.47) },
      { clip: 'sit', start: 9.5, target: at(150, 0.42, 0.47) },
    ];
    const headings = (list: object[]) => {
      const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 13, actions: list as never });
      return [plan.issues.map((i) => i.detail), Array.from({ length: 130 }, (_, k) => rootAt(plan, k / 10).heading)];
    };
    expect(headings([...actions].reverse())).toEqual(headings(actions));
  });

  /** the heading of a character that looks at two things in turn, and what the plan reports, with these sits among them */
  const besideTwo = (...sits: object[]) => {
    const at = (deg: number): V3 => [1.4 * Math.sin((deg * Math.PI) / 180), 1.3, 1.4 * Math.cos((deg * Math.PI) / 180)];
    const others = [
      { clip: 'stare', start: 1, end: 3, target: at(60) },
      { clip: 'stare', start: 3.7, end: 6, target: at(70) },
    ];
    const plan = synthetic({ height: H, at: [0, 0, 0], horizon: 8, actions: [...others, ...sits].sort((x, y) => (x as { start: number }).start - (y as { start: number }).start) as never });
    return { codes: plan.issues.map((i) => i.code), at: Array.from({ length: 80 }, (_, k) => rootAt(plan, k / 10).heading) };
  };

  it('a sit without a seat, which is refused, leaves the turns to other actions as they are', () => {
    const free = besideTwo();
    expect(Math.max(...free.at)).toBeGreaterThan(1);
    // (just after the first action begins, in the pause between the two, and as the second one begins)
    for (const start of [1.3, 3.3, 3.7]) {
      const refused = besideTwo({ clip: 'sit', start });
      expect(refused.codes, `sit at ${start}`).toContain('sit-room');
      expect(refused.at, `sit at ${start}`).toEqual(free.at);
    }
  });

  it('a sit whose seat is out of reach, which is refused, turns nobody toward it', () => {
    const free = besideTwo();
    // (0.7 m to the left and 2 m behind; the last one after both actions, on the way home)
    for (const target of [
      [0.7, 0.47, 0],
      [0, 0.47, -2],
    ])
      for (const start of [1.3, 3.3, 3.7, 7]) {
        const refused = besideTwo({ clip: 'sit', start, target });
        expect(refused.codes, `sit at ${start} on ${target}`).toContain('sit-room');
        expect(refused.at, `sit at ${start} on ${target}`).toEqual(free.at);
      }
  });

  // the join of the seat (sitting.ts) and the feet that answer an action (acting.ts): neither lane tested both in one shot
  const acted = (actions: Array<{ clip: string; start: number; end?: number }>) => {
    const all = actions.map((a) => (a.clip === 'sit' ? { ...a, target: SEAT } : a)) as CharacterPlacement['actions'];
    const plan = synthetic({ height: H, at: [SEAT[0], 0, SEAT[2]], rotationY: 0.5, horizon: 8, actions: all, acting: actingEnvelope(all, 8, H, 0.3) });
    return { plan, stances: plan.stances.map((s) => `${s.kind}.${s.side}@${Math.max(0, s.hs).toFixed(1)}`), codes: plan.issues.map((i) => i.code) };
  };

  it('a recoil, a kneel or a crouch of a sitting character takes no foot off its seated footprint', () => {
    expect(
      acted([
        { clip: 'sit', start: 0 },
        { clip: 'recoil', start: 3, end: 5 },
      ]),
    ).toMatchObject({ stances: ['seated.L@0.0', 'seated.R@0.0'], codes: [] });
    // regression: the kneel stood the character up at 3 s and moved both feet 0.42 m at once, and no issue said so
    for (const clip of ['kneel', 'crouch-inspect']) {
      const { plan, stances, codes } = acted([
        { clip: 'sit', start: 0 },
        { clip, start: 3, end: 5 },
      ]);
      expect(stances, clip).toEqual(['seated.L@0.0', 'seated.R@0.0']);
      expect(codes, clip).toEqual(['acting-walk']);
      expect(plan.issues[0].detail).toBe(`${clip} at 3s overlaps a sit: the seat holds the body`);
    }
  });

  it('the feet answer an action before and after a sit as without one', () => {
    const recoil = { clip: 'recoil', start: 4, end: 6 };
    const steps = (r: ReturnType<typeof acted>) => r.stances.filter((s) => Number(s.split('@')[1]) >= 4);
    expect(steps(acted([recoil]))).toHaveLength(2);
    expect(steps(acted([{ clip: 'sit', start: 0, end: 2.5 }, recoil]))).toEqual(steps(acted([recoil])));
    expect(
      acted([
        { clip: 'sit', start: 0, end: 2 },
        { clip: 'kneel', start: 3.5, end: 6 },
      ]),
    ).toMatchObject({ stances: expect.arrayContaining(['kneel.R@3.9']), codes: [] });
    const before = acted([
      { clip: 'recoil', start: 0.5, end: 2 },
      { clip: 'sit', start: 4 },
    ]);
    expect(before.stances.filter((s) => s.startsWith('balance'))).toHaveLength(2);
    expect(before.stances.slice(-2)).toEqual(['seated.L@4.4', 'seated.R@4.9']);
    // a sit that cuts the recoil short: the foot that is back steps to the seat first
    expect(
      acted([
        { clip: 'recoil', start: 0.5, end: 3 },
        { clip: 'sit', start: 2 },
      ]).stances.slice(-2),
    ).toEqual(['seated.R@2.4', 'seated.L@2.9']);
  });

  it('a seat the feet cannot reach the floor from is a reach issue', () => {
    expect(sit({ seat: [0.4, 1.05, 0.2] }).issues.map((i) => i.code)).toContain('reach');
  });
});

describe('sitting down and getting up, as drawn', () => {
  const SEAT: V3 = [0, 0.51, -20];
  const FRONT: V3 = [0, 0, -19.58];
  const UNDER: V3 = [0, 0, -20];
  const sit = (start: number, end?: number) => ({ clip: 'sit', start, ...(end === undefined ? {} : { end }), target: SEAT });
  const walk = (start: number, to: V3) => ({ clip: 'walk', start, path: [to] });
  // (REVIEW: 394, 401, 399 and 404 mm at once, and a second sit that was never drawn)
  const CASES: Array<[name: string, at: V3, actions: object[], until: number]> = [
    ['sits, then stands', UNDER, [sit(0, 2)], 4],
    ['stands, then sits', UNDER, [sit(1.5)], 5],
    ['sits, then walks', UNDER, [sit(0, 2), walk(3.2, [0, 0, -17])], 7],
    ['walks, then sits', [0, 0, -23], [walk(0, UNDER), sit(4)], 7],
    ['walks to the front of the seat, sits, walks on', [0, 0, -22.6], [walk(0, FRONT), sit(4, 6), walk(6, [0, 0, -17])], 10],
    ['sits twice', UNDER, [sit(0, 1.5), sit(2.5, 4)], 5.5],
    ['sits down for a moment, reaching', FRONT, [sit(1, 2.4), { clip: 'reach', start: 0.8, end: 3, target: [0.2, 0.9, -19] }], 4],
  ];
  it.each(CASES)('%s: no jump, no lost lock, the feet within the limits', { timeout: 120_000 }, (_name, at, actions, until) => {
    const { report, plans } = runRuntime([{ character: 'operator-ops11', placement: { cast: 'a', at, rotationY: 0, actions: actions as never } }], {
      envId: 'station-exterior',
      until,
      freshEvery: 30,
    });
    expect(report.discontinuities).toEqual([]);
    expect(report.lockLoss.unexplained).toEqual([]);
    expect(report.unmeasured).toEqual([]);
    expect(report.pass).toBe(true);
    expect(plans.a.issues.filter((i) => i.code.startsWith('sit'))).toEqual([]);
    expect(plans.a.sits).toHaveLength(actions.filter((a) => (a as { clip: string }).clip === 'sit').length);
  });
});
