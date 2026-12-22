/**
 * Seated characters in locomotion 2.0.0 (RC-3): the plan has a footprint for each foot of a sitting character, the
 * runtime solves both legs onto them, and the pelvis rests on the seat.
 *
 * Regression: the plan had no seated stance (it kept the standing footprints under the seat) and the runtime drew the
 * seated layer's leg angles on the idle pelvis, whose roll swung both feet: 35.0 mm drift, 5.9 mm into the floor and
 * 5.3 mm above it in testbed-seated-posture S01, and no IK target at all to measure the feet against.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type CharacterPlacement } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { FOOT_CONTACT_LIMITS, measureFootContact } from '../src/engines/character/contact-metrics.js';
import { contactSchedule, footstepEvents, sampleAt, type CharacterPlan, type Side, type V3 } from '../src/engines/character/gait/index.js';
import { HIP_ABOVE_SEAT, seatedLegs } from '../src/engines/character/posture.js';
import { actingEnvelope } from '../src/engines/character/runtime/acting-pelvis.js';
import { shotLocomotion } from '../src/engines/render/host/render-shot.js';
import { buildShot, type HarnessCharacter } from './helpers/character-harness.js';
import { drawnFoot, lowestY } from './helpers/drawn-sole.js';
import { synthetic } from './helpers/gait-fixtures.js';
import { footSamplesOf } from './helpers/runtime-foot-samples.js';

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

  it('a sit inside a shot: standing footprints outside it, seated ones inside, no footstep for either', () => {
    const p = sit({ start: 1, end: 3 });
    expect(kinds(p)).toEqual(['stand.L', 'stand.R', 'seated.L', 'seated.R', 'stand.L', 'stand.R']);
    const y = (t: number) => sampleAt(p, t, 'procedural').pelvis.offset[1];
    const seatedY = SEAT[1] + HIP_ABOVE_SEAT * H;
    const standing = sit({ start: 5.9 });
    const free = sampleAt(standing, 0.5, 'procedural').pelvis.offset[1];
    // the smoothing of the reach drop does not reach across the pose cut
    for (const t of [0, 0.5, 0.99, 3, 3.01, 4]) expect(y(t)).toBeCloseTo(free, 6);
    for (const t of [1, 1.01, 2, 2.99]) expect(y(t)).toBeCloseTo(seatedY, 5);
    expect(sampleAt(p, 0.99, 'procedural').seated).toBeUndefined();
    expect(sampleAt(p, 1, 'procedural').seated).toBe(true);
    expect(sampleAt(p, 3, 'procedural').seated).toBeUndefined();
    expect(p.stances.slice(2).map((s) => s.reason)).toEqual(Array(4).fill('authored-step'));
    expect(footstepEvents(p)).toEqual([]);
    for (const s of p.stances) expect(s.hs <= s.ff && s.ff <= s.ho && s.ho <= s.to).toBe(true);
  });

  it('a walk ends the sit: the character stands up at its seat and walks off', () => {
    const p = sit({ rotationY: 0, more: [{ clip: 'walk', start: 2, path: [[0.4, 0, 2.6]] } as never] });
    expect(kinds(p).slice(0, 4)).toEqual(['seated.L', 'seated.R', 'stand.L', 'stand.R']);
    expect(p.stances[2].hs).toBe(2);
    expect(
      kinds(p)
        .slice(4)
        .filter((k) => k.startsWith('seated') || k.startsWith('stand')),
    ).toEqual([]);
    expect(footstepEvents(p).length).toBe(p.walks[0].steps);
    expect(sampleAt(p, 5.5, 'procedural').seated).toBeUndefined();
  });

  // the join of the seat (standing.ts stand) and the feet that answer an action (acting.ts): neither lane tested both in one shot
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
    expect(acted([{ clip: 'sit', start: 0, end: 2.5 }, recoil]).stances).toEqual(['seated.L@0.0', 'seated.R@0.0', 'stand.L@2.5', 'stand.R@2.5', ...acted([recoil]).stances.slice(2)]);
    expect(acted([recoil]).stances.slice(2)).toHaveLength(2);
    expect(
      acted([
        { clip: 'sit', start: 0, end: 2.5 },
        { clip: 'kneel', start: 3.5, end: 6 },
      ]),
    ).toMatchObject({ stances: expect.arrayContaining(['kneel.R@3.9']), codes: [] });
    const before = acted([
      { clip: 'recoil', start: 0.5, end: 2 },
      { clip: 'sit', start: 4 },
    ]);
    expect(before.stances.slice(-2)).toEqual(['seated.L@4.0', 'seated.R@4.0']);
    expect(before.stances.filter((s) => s.startsWith('balance'))).toHaveLength(2);
    // a sit that cuts the recoil short begins at its own time
    expect(
      acted([
        { clip: 'recoil', start: 0.5, end: 3 },
        { clip: 'sit', start: 2 },
      ]).stances.slice(-2),
    ).toEqual(['seated.L@2.0', 'seated.R@2.0']);
    // only the first sit is planned: in a later one the character stands, and keeps its balance
    expect(acted([{ clip: 'sit', start: 0, end: 1 }, { clip: 'sit', start: 3 }, recoil]).stances.filter((s) => s.startsWith('balance'))).toHaveLength(2);
  });

  it('a seat the feet cannot reach the floor from is a reach issue', () => {
    expect(sit({ seat: [0.4, 1.05, 0.2] }).issues.map((i) => i.code)).toContain('reach');
  });
});
