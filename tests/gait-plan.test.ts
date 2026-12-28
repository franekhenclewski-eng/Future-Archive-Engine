/**
 * The contact-space locomotion plan (locomotion 2.0.0) as pure plan checks: footprints fixed during stance, contact
 * windows, start and stop steps, corners, turns in place, speeds, floor heights, body sizes and the two drawers. The
 * plan's own foot is measured with the six owner metrics (contact-metrics.ts); legs by analytic IK (gait-fixtures.ts).
 * The regressions at the end measure the motion they were found on with the same assertion: it fails there.
 */
import { describe, expect, it } from 'vitest';
import { prng, smoothstep } from '../src/core/math.js';
import { characters } from '../src/engines/character/characters.js';
import { measureFootContact, type ContactReport } from '../src/engines/character/contact-metrics.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { hipTwist } from '../src/engines/character/gait/heading.js';
import { ACTION_BLEND, rampTime, turnPairTime } from '../src/engines/character/gait/params.js';
import {
  GRID_DT,
  PLAN_WALK,
  cadence,
  contactSchedule,
  footOutline,
  footPointsOf,
  footPoseAt,
  footstepEvents,
  lowestAt,
  planCharacter,
  rootAt,
  sampleAt,
  speedBand,
  stepLength,
  type CharacterPlan,
  type Drawer,
  type FloorSampler,
  type V3,
} from '../src/engines/character/gait/index.js';
import { floorSampler } from '../src/engines/character/locomotion-shot.js';
import { flatFloor, planSample, planSamples, straight, synthetic, syntheticInput, unmeasuredBody, type SyntheticOpts } from './helpers/gait-fixtures.js';

const DRAWERS: Drawer[] = ['procedural', 'identity'];
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function metrics(plan: CharacterPlan, drawer: Drawer, fps = 60, floor: (x: number, z: number) => number = () => 0): ContactReport {
  return measureFootContact({
    samples: planSamples(plan, fps, drawer),
    schedules: { [plan.cast]: contactSchedule(plan) },
    floor,
    fps,
    resample: (t) => [planSample(plan, t, -1, drawer)],
  });
}

function expectClean(plan: CharacterPlan, floor?: (x: number, z: number) => number) {
  for (const d of DRAWERS) {
    const r = metrics(plan, d, 60, floor);
    expect(r.drift.max, `${d} drift`).toBeLessThan(1e-3);
    expect(r.lift.max, `${d} lift`).toBeLessThan(1e-3);
    expect(r.penetration.max, `${d} penetration`).toBeLessThan(1e-3);
    expect(r.ikError.max, `${d} IK error`).toBeLessThan(1e-3);
    expect(r.discontinuities, `${d} discontinuities`).toEqual([]);
    expect(r.lockLoss.unexplained, `${d} unexplained lock loss`).toEqual([]);
    expect(r.unmeasured).toEqual(unmeasuredBody(plan, d));
    expect(r.pass).toBe(!r.unmeasured.length);
  }
}

const CORNER_62: SyntheticOpts = {
  actions: [
    {
      clip: 'walk',
      start: 0.5,
      speed: 1,
      path: [
        [0, 0, 2.5],
        [2.2, 0, 3.7],
      ],
    },
  ],
};
const CORNER_100: SyntheticOpts = {
  actions: [
    {
      clip: 'walk',
      start: 0.5,
      speed: 1,
      path: [
        [0, 0, 2.5],
        [2.5, 0, 2.0],
      ],
    },
  ],
  horizon: 12,
};
const TURN_IN_PLACE: SyntheticOpts = { actions: [{ clip: 'turn', start: 0.5, target: [-2, 1.5, -0.5] }], horizon: 6 };
const START_TURN_169: SyntheticOpts = { rotationY: 169 * DEG, initialHeading: 169 * DEG, actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 3]] }], horizon: 12 };

/** archive-001 S06 (lead): a walk at 0.85 into a stare at the core that starts before arrival (walk-end facing). */
const S06_LEAD = characters['ilse-maren'];
const S06: SyntheticOpts = {
  height: S06_LEAD.height,
  gait: S06_LEAD.gait,
  at: [0.4, 0, 1.6],
  actions: [
    { clip: 'walk', start: 0, path: [[0.85, 0, -0.75]], speed: 0.85 },
    { clip: 'stare', start: 2.2, target: '@unit7.core' },
  ],
  targets: { '@unit7.core': [0, 1.5, -2.6] },
  horizon: 4.2,
};
const CORE: V3 = [0, 1.5, -2.6];

describe('stance: footprints are fixed, the six metrics are zero on the plan', () => {
  it.each([
    ['straight 4 m at 1.0', () => straight(4, 1.0, 0.5)],
    ['straight 3 m at 0.5', () => straight(3, 0.5, 0.5)],
    ['straight 6 m at 1.4', () => straight(6, 1.4, 0.5)],
    ['corner 62°', () => synthetic(CORNER_62)],
    ['corner stop 100°', () => synthetic(CORNER_100)],
    ['turn in place', () => synthetic(TURN_IN_PLACE)],
    ['start turn 169°', () => synthetic(START_TURN_169)],
    ['archive-001 S06 lead', () => synthetic(S06)],
  ])('%s', (_name, make) => {
    const plan = make();
    expect(plan.issues.filter((i) => i.code === 'reach')).toEqual([]);
    expectClean(plan);
  });

  it('the frame-step rule of a backend that cannot resample finds no discontinuity in the plan at 24, 25, 30 or 60 fps', () => {
    for (const plan of [straight(4, 1.0, 0.5), straight(6, 1.4, 0.5), synthetic(CORNER_100), synthetic(TURN_IN_PLACE), synthetic(S06)])
      for (const fps of [24, 25, 30, 60])
        for (const d of DRAWERS) {
          const samples = planSamples(plan, fps, d);
          // the plan's own steps, and the neighbour rule for a schedule that does not carry its plan
          const bare = { ...contactSchedule(plan), plan: undefined };
          for (const schedule of [contactSchedule(plan), bare]) {
            const r = measureFootContact({ samples, schedules: { [plan.cast]: schedule }, floor: () => 0, fps });
            expect(r.discontinuityCheck.method).toBe(schedule.plan ? 'plan-steps' : 'frame-steps');
            expect(r.discontinuities, `${d} at ${fps} fps`).toEqual([]);
            // without its plan a schedule does not say where the boots have to be drawn, which is no pass
            expect(r.unmeasured).toEqual(schedule.plan ? [] : ['c: the schedule carries no plan to compare the drawn boots with']);
            expect(r.pass).toBe(schedule.plan !== undefined);
          }
          // a shot that starts and ends inside the motion (the first and last steps have neighbours on one side only)
          const cut = samples.filter((x) => x.t >= 2.1 && x.t <= 3.6);
          expect(measureFootContact({ samples: cut, schedules: { [plan.cast]: bare }, floor: () => 0, fps }).discontinuities, `${d} at ${fps} fps, cut`).toEqual([]);
        }
  });

  it('stance origins never move between heel strike and toe off, and the stances of a side never overlap', () => {
    const plan = synthetic(CORNER_62);
    for (const side of ['L', 'R'] as const) {
      const list = plan.stances.filter((s) => s.side === side);
      for (let k = 1; k < list.length; k++) expect(list[k].hs).toBeGreaterThan(list[k - 1].to);
      for (const s of list) {
        expect(s.hs).toBeLessThanOrEqual(s.ff);
        expect(s.ff).toBeLessThanOrEqual(s.ho);
        expect(s.ho).toBeLessThanOrEqual(s.to);
      }
    }
  });
});

describe('contact windows', () => {
  it('tile [0, horizon] per side without gaps or overlaps, and list the active points of each sub-phase', () => {
    for (const plan of [straight(4, 1.0, 0.5), synthetic(CORNER_100), synthetic(TURN_IN_PLACE)]) {
      const sched = contactSchedule(plan);
      for (const side of ['L', 'R'] as const) {
        const ws = sched.windows.filter((w) => w.side === side).sort((a, b) => a.t0 - b.t0);
        expect(ws[0].t0).toBe(0);
        expect(ws[ws.length - 1].t1).toBeCloseTo(plan.horizon, 9);
        for (let k = 1; k < ws.length; k++) expect(ws[k].t0).toBeCloseTo(ws[k - 1].t1, 9);
        for (const w of ws) {
          const want = { 'HS-FF': ['heel'], 'FF-HO': ['heel', 'ball'], stand: ['heel', 'ball', 'tip'], 'HO-TO': ['ball', 'tip'], swing: [] }[w.kind];
          expect(w.active).toEqual(want);
          expect(w.footprint === null).toBe(w.kind === 'swing');
        }
      }
    }
  });

  it('footstep events are the heel strikes, with scuffs for short turn steps', () => {
    const plan = synthetic(TURN_IN_PLACE);
    const ev = footstepEvents(plan);
    expect(ev.length).toBe(plan.stances.filter((s) => s.hs >= 0 && s.hs <= plan.horizon).length);
    expect(ev.every((e) => e.reason === 'turn-step')).toBe(true);
    expect(ev.some((e) => e.kind === 'scuff')).toBe(true);
  });
});

describe('start and stop', () => {
  it('both feet stay planted during the weight shift; the first step is the start step, at least firstStepMin long', () => {
    const plan = straight(4, 1.0, 0.5);
    const w = plan.walks[0];
    expect(w.tGo).toBe(0.5);
    expect(w.tLift).toBeCloseTo(w.tGo + PLAN_WALK.weightShift, 9);
    const first = plan.stances.find((s) => s.kind === 'start')!;
    const standing = plan.stances.find((s) => s.side === first.side && s.kind === 'stand')!;
    expect(standing.to).toBeCloseTo(w.tLift, 9);
    const L = plan.body.legLength;
    expect(first.footprint.origin[2] - standing.footprint.origin[2]).toBeGreaterThanOrEqual(PLAN_WALK.firstStepMin * L);
    expect(plan.stances.filter((s) => s.kind === 'start')).toHaveLength(1);
  });

  it('the closing steps bring the feet together at the rest point, at stance width, facing the final heading', () => {
    const plan = straight(4, 1.0, 0.5);
    const closing = plan.stances.filter((s) => s.kind === 'closing');
    expect(closing).toHaveLength(2);
    const [a, b] = closing;
    expect(a.side).not.toBe(b.side);
    const mid = [(a.footprint.origin[0] + b.footprint.origin[0]) / 2, (a.footprint.origin[2] + b.footprint.origin[2]) / 2];
    expect(Math.hypot(mid[0], mid[1] - 4)).toBeLessThan(1e-6);
    expect(Math.hypot(a.footprint.origin[0] - b.footprint.origin[0], a.footprint.origin[2] - b.footprint.origin[2])).toBeCloseTo(2 * plan.body.stanceHalfWidth, 6);
    // the last heel strike lands as the root comes to rest (CLOSING_LEAD 0)
    expect(Math.max(a.hs, b.hs)).toBeCloseTo(plan.walks[0].tArrive, 2);
    expect(rootAt(plan, plan.walks[0].tArrive + 0.5).position).toEqual([0, 0, 4]);
  });

  it('a walk keeps its arrival (start + length / speed + 0.25 s) when the cruise can absorb the ramps (R1), else publishes the shift', () => {
    const plan = straight(4, 1.0, 0.5);
    expect(plan.walks[0].tArrive).toBeCloseTo(0.5 + 4 / 1.0 + 0.25, 9);
    expect(plan.walks[0].arrivalShift).toBe(0);
    expect(plan.walks[0].cruiseRatio).toBeGreaterThanOrEqual(PLAN_WALK.arrivalScale[0]);
    expect(plan.walks[0].cruiseRatio).toBeLessThanOrEqual(PLAN_WALK.arrivalScale[1] + 1e-9);
    const short = straight(1.2, 1.0, 0.5);
    expect(short.walks[0].arrivalShift).toBeGreaterThan(0);
    expect(short.walks[0].cruiseRatio).toBeCloseTo(PLAN_WALK.arrivalScale[1], 9);
    expect(short.issues.map((i) => i.code)).toContain('arrival-shift');
  });

  // regression: the cruise was raised to keep an arrival that nobody sees, so in ARCHIVE 003 S01 the lead was 0.3 m further
  // at the cut than when the shot was framed, and walked out of the picture
  it('a walk that the end of the shot cuts keeps its authored speed: at the cut it is where the shot was framed for', () => {
    const cut = (shotEnd?: number) => planCharacter({ ...syntheticInput({ actions: [{ clip: 'walk', start: 0.5, speed: 1.0, path: [[0, 0, 4]] }] }), shotEnd });
    const [w] = cut(3.4).walks;
    expect([w.cruiseRatio, w.arrivalShift]).toEqual([1, 0]);
    expect(w.asked).toBeCloseTo(4.75, 9);
    // framed for the authored speed after a start of 0.5 s: v·(t − 0.25)
    expect(Math.abs(rootAt(cut(3.4), 3.4).position[2] - 2.65)).toBeLessThan(0.15);
    // one that arrives in the shot, on its last frame too, keeps its arrival
    for (const end of [4.75, 6, undefined]) expect(cut(end).walks[0].tArrive).toBeCloseTo(4.75, 9);
  });
});

describe('corners and turns', () => {
  it('a corner ≤ 90° is a walking turn: a fillet, root heading C1 and within ω_max = maxTurnWalking·cadence (RC-16)', () => {
    const plan = synthetic(CORNER_62);
    const w = plan.walks[0];
    expect(w.path.some((p) => p.kind === 'arc')).toBe(true);
    expect(w.cornerCutMax).toBeLessThan(0.25);
    const omega = PLAN_WALK.maxTurnWalking * DEG * cadence(w.cruise, plan.body.legLength);
    let rate = 0;
    for (let k = 1; k < plan.heading.v.length; k++) rate = Math.max(rate, Math.abs(plan.heading.v[k] - plan.heading.v[k - 1]) / GRID_DT);
    // (the direction of travel that switched at the corner, smoothed over ±0.2 s, turned more than twice as fast)
    expect(rate).toBeLessThanOrEqual(omega * 1.001);
  });

  it('a corner > 90° is a corner stop: two legs with turn steps between them, the root still while turning', () => {
    const plan = synthetic(CORNER_100);
    expect(plan.walks).toHaveLength(2);
    const [a, b] = plan.walks;
    expect(b.start).toBeGreaterThanOrEqual(a.tArrive);
    expect(b.startTurn).toBeGreaterThan(0);
    const turns = plan.stances.filter((s) => s.kind === 'turn' && s.hs > a.tArrive && s.hs < b.tGo);
    // one pair takes 50°, the first steps of the second leg the rest
    expect(turns).toHaveLength(2);
    expect(turns.every((s) => s.reason === 'turn-step')).toBe(true);
    const p0 = rootAt(plan, a.tArrive).position;
    for (let t = a.tArrive; t <= b.tGo; t += 0.05) expect(rootAt(plan, t).position).toEqual(p0);
  });

  // regression: one tight corner capped the speed of the whole walk, here to 0.09 m/s (2.1 m in 23 s, reported only as a
  // late arrival)
  it('a corner whose segments are too short to walk around at minSpeed is a corner stop; the walk keeps its speed', () => {
    const corner = (deg: number, a: number, b: number) =>
      synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0.4,
            speed: 1.42,
            path: [
              [0, 0, a],
              [b * Math.sin(deg * DEG), 0, a + b * Math.cos(deg * DEG)],
            ],
          },
        ],
        horizon: 14,
      });
    for (const [deg, a, b] of [
      [90, 1.6, 0.5],
      [-90, 0.5, 1.6],
      [60, 0.4, 0.4],
    ] as const) {
      const plan = corner(deg, a, b);
      const name = `${a} + ${b} m, ${deg}°`;
      expect(plan.walks, name).toHaveLength(2);
      for (const w of plan.walks) expect(w.cruiseRatio, name).toBeGreaterThanOrEqual(PLAN_WALK.arrivalScale[0] - 1e-9);
      expect(plan.walks[1].tArrive, name).toBeLessThan(7.5);
      expect(
        plan.issues.filter((i) => !['arrival-shift', 'turn-slow'].includes(i.code)),
        name,
      ).toEqual([]);
      expectClean(plan);
    }
    // a corner that fits is still walked around, as slowly as it asks and never below minSpeed
    const [w, ...rest] = corner(90, 1.2, 1.2).walks;
    expect(rest).toEqual([]);
    expect(w.path.some((p) => p.kind === 'arc')).toBe(true);
    expect(w.cruise).toBeGreaterThanOrEqual(PLAN_WALK.minSpeed);
  });

  // regression (LOCO_EXT 2.1): the corner's speed was the speed of the whole walk, 0.27 to 0.42 of the authored one here
  it('a corner without room slows down the walk there, not on the straights before and after it', () => {
    const L = synthetic({ actions: [] }).body.legLength;
    for (const [a, b, deg, speed, straight, late] of [
      // length of both segments (m), corner, authored speed (m/s); its share at least reached on a straight; rest at most so late (s)
      [1.5, 3, 90, 1.2, 0.85, 2],
      [4, 1.2, 80, 1.4, 0.85, 2.2],
      [1.2, 1.2, 90, 1, 0.75, 2.4],
    ] as const) {
      const plan = synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0,
            speed,
            path: [
              [0, 0, a],
              [b * Math.sin(deg * DEG), 0, a + b * Math.cos(deg * DEG)],
            ],
          },
        ],
        horizon: 14,
      });
      const name = `${a} + ${b} m, ${deg}° at ${speed} m/s`;
      expect(plan.walks, name).toHaveLength(1);
      const [w] = plan.walks;
      const arc = w.path.find((p) => p.kind === 'arc')!;
      if (arc.kind !== 'arc') throw new Error('no arc');
      let top = 0;
      let round = 0;
      for (let t = w.tGo; t <= w.tArrive; t += 1 / 60) {
        const { position: at, speed: v } = rootAt(plan, t);
        if (Math.abs(Math.hypot(at[0] - arc.center[0], at[2] - arc.center[1]) - arc.radius) < 1e-9) round = Math.max(round, v);
        else top = Math.max(top, v);
      }
      // the arc is walked at ω_max: maxTurnWalking per step (its steps are those of a walk at the speed it is given)
      expect(stepLength(round, L, speed), name).toBeLessThanOrEqual(arc.radius * PLAN_WALK.maxTurnWalking * DEG * 1.01);
      expect(top / speed, name).toBeGreaterThanOrEqual(straight);
      expect(w.arrivalShift, name).toBeLessThanOrEqual(late);
      expect(
        plan.issues.filter((i) => !['arrival-shift', 'corner-cut'].includes(i.code)),
        name,
      ).toEqual([]);
      expectClean(plan);
    }
  });

  // regression: the longer steps of a slow walk asked for a wider arc, a walk at 0.45 m/s stopped at a corner that it walks around at 0.9
  it('a slow walk takes a corner as a faster one does: around it wherever that one goes around it, at most 30° in a step', () => {
    const corner = (speed: number, deg: number, length: number) =>
      synthetic({
        actions: [
          {
            clip: 'walk',
            start: 0.3,
            speed,
            path: [
              [0, 0, 2],
              [length * Math.sin(deg * DEG), 0, 2 + length * Math.cos(deg * DEG)],
            ],
          },
        ],
        horizon: (2 + length) / speed + 8,
      });
    for (const [speed, deg, length, late] of [
      // authored speed (m/s), corner, segment behind it (m); at rest at most so late (s)
      [0.45, 75, 0.8, 0.8],
      [0.55, 90, 1.3, 0.25],
      [0.55, 60, 0.8, 0.8],
      [0.65, 45, 0.6, 0.8],
      [0.65, 90, 1.3, 0.8],
    ] as const) {
      const plan = corner(speed, deg, length);
      const name = `${speed} m/s, ${deg}°, ${length} m`;
      expect(plan.walks.length, name).toBe(corner(1, deg, length).walks.length);
      expect(plan.walks, name).toHaveLength(1);
      expect(plan.walks[0].arrivalShift, name).toBeLessThanOrEqual(late);
      const prints = plan.stances.filter((s) => s.kind === 'walk' || s.kind === 'start').sort((x, y) => x.hs - y.hs);
      for (let k = 1; k < prints.length; k++) expect(Math.abs(wrapA(prints[k].footprint.yaw - prints[k - 1].footprint.yaw)), name).toBeLessThanOrEqual(PLAN_WALK.maxTurnWalking * DEG + 1e-9);
      expectClean(plan);
    }
  });

  // regression: the longer stop of a slow walk refused an authored `end` that the walk reaches with the stop of any other
  it('a slow walk meets every end that its ramps and 1.15 times its speed can meet', () => {
    const [, faster] = PLAN_WALK.arrivalScale;
    const rnd = prng(4201);
    const people = Object.values(characters);
    const walks = Array.from({ length: 16 }, (_, i) => {
      const figure = people[Math.floor(rnd() * people.length)];
      const speed = 0.45 + 0.3 * rnd();
      const length = 1.2 + 1.6 * rnd();
      const top = speed * faster;
      return { figure, speed, length, end: 0.3 + length / top + rampTime(top) + 0.01 + 0.2 * rnd(), asked: 0.3 + length / speed + 0.25, shot: i % 4 === 3 };
    });
    const late = walks.flatMap(({ figure, speed, length, end, asked, shot }) => {
      const input = (own: boolean) =>
        syntheticInput({ figure, actions: [{ clip: 'walk', start: 0.3, speed: speed / (figure.gait ?? 1), ...(own ? { end } : {}), path: [[0, 0, length]] }], horizon: end + 3 });
      // every fourth one has no end of its own, but that of the shot
      const by = shot ? Math.max(end, asked) : end;
      const [w] = planCharacter(shot ? { ...input(false), shotEnd: by } : input(true)).walks;
      return w.tArrive <= by + 1e-3 ? [] : [`${figure.id}, ${speed.toFixed(3)} m/s, ${length.toFixed(3)} m: ${(w.tArrive - by).toFixed(3)} s after ${shot ? 'the shot' : 'its end'}`];
    });
    expect(late).toEqual([]);
    // the two walks it was found on: one straight ahead, one round a corner
    const found = (id: string, action: Record<string, unknown>) =>
      synthetic({ figure: characters[id], actions: [{ clip: 'walk', start: 0.3, ...action }] as SyntheticOpts['actions'], horizon: 10 }).walks.map((w) => w.arrivalShift);
    for (const shifts of [
      found('operator-hale', { end: 3.48, speed: 0.6842, path: [[0, 0, 1.902]] }),
      found('ana-petrov', {
        end: 5.84,
        speed: 0.6284,
        path: [
          [0, 0, 2.351],
          [0.413, 0, 2.747],
        ],
      }),
    ]) {
      expect(shifts).toHaveLength(1);
      expect(Math.abs(shifts[0])).toBeLessThan(1 / 30);
    }
  });

  // regression: walks that turned as they set out or stood at a corner, and walks that ended slower than they began, were refused for the room and the
  // time of the longer stop, with ends (and shots) that the usual steps meet
  it('a slow walk is refused for no end, no shot and no change of speed that the usual steps can walk', () => {
    interface Asked {
      who: string;
      speed: number;
      path: V3[];
      turned?: number;
      start?: number;
      end?: number;
      shot?: number;
      pace?: Array<{ from: number; speed: number; gait?: 'run' }>;
    }
    const planned = ({ who, speed, path, turned = 0, start = 0.3, end, shot, pace }: Asked, usual: boolean): CharacterPlan => {
      const figure = characters[who];
      const own = (v: number) => v / (figure.gait ?? 1);
      const action = { clip: 'walk', start, speed: own(speed), path, ...(end === undefined ? {} : { end }), ...(pace ? { pace: pace.map((p) => ({ ...p, speed: own(p.speed) })) } : {}) };
      const input = syntheticInput({ figure, rotationY: turned * DEG, initialHeading: turned * DEG, actions: [action] as SyntheticOpts['actions'], horizon: (shot ?? end ?? 12) + 6 });
      const { slowStep, stopSteps } = PLAN_WALK;
      try {
        // (params.ts walkWithout, for every walk)
        if (usual) Object.assign(PLAN_WALK, { slowStep: 0, stopSteps: 0 });
        return planCharacter(shot === undefined ? input : { ...input, shotEnd: shot });
      } finally {
        Object.assign(PLAN_WALK, { slowStep, stopSteps });
      }
    };
    const late = (plan: CharacterPlan, a: Asked) => {
      const { tArrive } = plan.walks[plan.walks.length - 1];
      return a.end !== undefined ? Math.abs(tArrive - a.end) : Math.max(0, tArrive - (a.shot ?? Infinity));
    };
    const faults = (plan: CharacterPlan) => plan.issues.filter((x) => ['pace-room', 'run-room', 'reach'].includes(x.code)).map((x) => x.code);

    // the walks it was found on: each was refused
    const found: Asked[] = [
      { who: 'operator-hale', speed: 0.5, turned: 40, path: [[0, 0, 2]], end: 4.55 },
      { who: 'kaito-reyes', speed: 0.666, turned: 49, path: [[0, 0, 2.105]], end: 4.32 },
      { who: 'researcher-hb04', speed: 0.638, turned: -57.5, path: [[0, 0, 3.558]], end: 5.86 },
      { who: 'security-sec02', speed: 0.567, path: [[0, 0, 2.069], [-1.928, 0, 0.692]], end: 10.38 },
      { who: 'operator-hale', speed: 0.628, path: [[0, 0, 1.199], [1.041, 0, 0.982]], shot: 6.07 },
      { who: 'researcher-hb04', speed: 0.8348 * (characters['researcher-hb04'].gait ?? 1), path: [[0, 0, 0.535], [0, 0, 0.981]], pace: [{ from: 0, speed: 0.538 * (characters['researcher-hb04'].gait ?? 1) }], end: 2.32 },
      { who: 'security-sec02', speed: 1.1113 * (characters['security-sec02'].gait ?? 1), start: 0.17, path: [[0, 0, 0.982], [0, 0, 4.3], [0, 0, 6.456]], pace: [{ from: 0, speed: 2.9794 * (characters['security-sec02'].gait ?? 1), gait: 'run' }, { from: 1, speed: 0.5938 * (characters['security-sec02'].gait ?? 1) }] },
      // (whose steps fit into its time with the usual ramps from some starts only)
      ...[0.26, 0.28, 0.3, 0.32, 0.34, 0.36].map((start): Asked => ({ who: 'operator-ops11', speed: 1.138, start, path: [[0, 0, 0.59], [0, 0, 1.335]], pace: [{ from: 0, speed: 0.607 }], end: 2.49 })),
    ]; // prettier-ignore
    for (const a of found) {
      const plan = planned(a, false);
      expect([faults(plan), late(plan, a) < 1 / 30], JSON.stringify(a)).toEqual([[], true]);
    }

    // an `end` that no walk can meet asks for the earliest arrival there is: never later than with the usual steps
    const rnd = prng(4303);
    const u = (a: number, b: number) => a + (b - a) * rnd();
    const people = Object.keys(characters);
    const later = Array.from({ length: 36 }, (_, i): Asked => {
      const who = people[Math.floor(rnd() * people.length)];
      const speed = u(0.45, 0.8);
      if (i % 3 === 0) return { who, speed, turned: u(30, 60) * (rnd() < 0.5 ? -1 : 1), path: [[0, 0, u(1.2, 3.5)]], end: 0.8 };
      const [first, second, turn] = [u(0.8, 2.5), u(0.8, 2.5), i % 3 === 1 ? u(95, 170) * (rnd() < 0.5 ? -1 : 1) * DEG : 0];
      const path: V3[] = [
        [0, 0, first],
        [second * Math.sin(turn), 0, first + second * Math.cos(turn)],
      ];
      return { who, speed: turn ? speed : u(0.9, 1.3), path, end: 0.8, ...(turn ? {} : { pace: [{ from: 0, speed }] }) };
    }).flatMap((a) => {
      const [plan, usual] = [planned(a, false), planned(a, true)];
      const more = plan.walks[plan.walks.length - 1].tArrive - usual.walks[usual.walks.length - 1].tArrive;
      return more <= 1e-3 && faults(plan).length <= faults(usual).length ? [] : [`${JSON.stringify(a)}: ${more.toFixed(3)} s later than with the usual steps, ${faults(plan)}`];
    });
    expect(later).toEqual([]);
  });

  it('turning in place: pairs of turn steps of at most maxTurnInPlace, the planted foot never pivots', () => {
    const plan = synthetic(TURN_IN_PLACE);
    const turns = plan.stances.filter((s) => s.kind === 'turn');
    expect(turns.length % 2).toBe(0);
    expect(turns.length).toBeGreaterThanOrEqual(4);
    for (const side of ['L', 'R'] as const) {
      const list = plan.stances.filter((s) => s.side === side);
      for (let k = 1; k < list.length; k++) expect(Math.abs(wrapA(list[k].footprint.yaw - list[k - 1].footprint.yaw))).toBeLessThanOrEqual(PLAN_WALK.maxTurnInPlace * DEG + 1e-9);
    }
    // the stance yaw is the footprint yaw for the whole stance: pivoting would change the heel-to-tip direction
    for (const s of turns)
      for (let t = s.ff; t <= Math.min(s.ho, plan.horizon); t += 0.05) {
        const f = footPoseAt({ stances: plan.stances, foot: plan.drawers.procedural.foot, pitch: plan.pushOff.procedural }, s.side, t);
        expect(Math.abs(wrapA(2 * Math.atan2(f.sole.quat[1], f.sole.quat[3]) - s.footprint.yaw))).toBeLessThan(1e-9);
      }
  });

  it('a start turn > maxTurnStart turns in pairs first; the first walking steps take the rest (start-turn-169)', () => {
    const plan = synthetic(START_TURN_169);
    const w = plan.walks[0];
    expect(w.startTurn).toBeGreaterThan(0);
    const pairs = plan.stances.filter((s) => s.kind === 'turn').length / 2;
    expect(pairs).toBe(Math.ceil((169 - PLAN_WALK.maxTurnStart) / PLAN_WALK.maxTurnInPlace));
    expect(Math.abs(rootAt(plan, w.tGo).heading) / DEG).toBeCloseTo(169 - pairs * PLAN_WALK.maxTurnInPlace, 3);
    expect(Math.abs(wrapA(rootAt(plan, w.tArrive).heading))).toBeLessThan(1e-3);
  });
});

describe('the hips and the feet in a turn (K10)', () => {
  /** Largest angle (degrees) between the root heading and a planted footprint, for each leg on its own. */
  const twist = (plan: CharacterPlan): number => {
    let worst = 0;
    const times = plan.stances.flatMap((s) => [s.hs, s.to]).filter((t) => t >= 0 && t <= plan.horizon);
    for (let k = 0; k * GRID_DT <= plan.horizon; k++) times.push(k * GRID_DT);
    for (const t of times) {
      const h = rootAt(plan, t).heading;
      for (const s of plan.stances) if (s.hs <= t && t <= s.to) worst = Math.max(worst, Math.abs(wrapA(h - s.footprint.yaw)) / DEG);
    }
    return worst;
  };
  const toward = (deg: number, z = 0): V3 => [3 * Math.sin(deg * DEG), 1.5, z + 3 * Math.cos(deg * DEG)];
  const standing = (clip: 'stare' | 'turn', deg: number): SyntheticOpts => ({ actions: [{ clip, start: 0.5, target: toward(deg) }], horizon: 8 });
  const starting = (deg: number): SyntheticOpts => ({ rotationY: deg * DEG, initialHeading: deg * DEG, actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 3]] }], horizon: 12 });
  const ending = (deg: number): SyntheticOpts => ({
    actions: [
      { clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 3]] },
      { clip: 'stare', start: 3, target: toward(deg, 3) },
    ],
    horizon: 10,
  });
  /** [case, plan input, the heading it must reach (degrees), or null when the action is over before a turn could end] */
  const CASES: Array<[string, SyntheticOpts, number | null]> = [
    ...[25, 50, 60, 90, 120, 150, 180].map((d): [string, SyntheticOpts, number] => [`stare ${d}°`, standing('stare', d), d]),
    ...[60, 90, 180].map((d): [string, SyntheticOpts, number] => [`turn ${d}°`, standing('turn', d), d]),
    ...[35, 45, 50, 60, 120, 169, 180].map((d): [string, SyntheticOpts, number] => [`start turn ${d}°`, starting(d), 0]),
    ...[60, 90, 150, 180].map((d): [string, SyntheticOpts, number] => [`facing ${d}° at a walk's end`, ending(d), d]),
    ['a stare that is over before a turn could end', { actions: [{ clip: 'stare', start: 0.5, end: 1.5, target: toward(120) }], horizon: 8 }, null],
    [
      'two targets on opposite sides',
      {
        actions: [
          { clip: 'stare', start: 0.5, end: 2, target: toward(90) },
          { clip: 'stare', start: 2.2, target: toward(-90) },
        ],
        horizon: 10,
      },
      -90,
    ],
    [
      'a second target that starts during the turn to the first (its shorter side changes half way)',
      {
        actions: [
          { clip: 'stare', start: 0.5, target: toward(150) },
          { clip: 'stare', start: 0.9, target: toward(-60) },
        ],
        horizon: 10,
      },
      -60,
    ],
    [
      'an action that fades out as a walk ends',
      {
        actions: [
          { clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 3]] },
          { clip: 'stare', start: 3, end: 4.4, target: toward(100, 3) },
        ],
        horizon: 10,
      },
      null,
    ],
    [
      'a turn cut by a walk',
      {
        actions: [
          { clip: 'turn', start: 0.2, end: 2.2, target: toward(90) },
          { clip: 'walk', start: 2.2, speed: 1, path: [[3, 0, 0]] },
        ],
        horizon: 10,
      },
      90,
    ],
  ];

  it.each(CASES)('%s: no planted leg is twisted more than hipTwistMax, the heading gets there and never jumps, the feet are clean', (_name, opts, to) => {
    const plan = synthetic(opts);
    expect(twist(plan)).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
    expect(plan.issues.filter((i) => i.code === 'hip-twist')).toEqual([]);
    if (to !== null) expect(Math.abs(wrapA(rootAt(plan, plan.horizon).heading - to * DEG)) / DEG).toBeLessThan(0.1);
    // C1: the turn rate never changes by more than a facing turn of 180° over 0.8 s starts with (6·Δ/T² = 1700°/s²)
    let rate = 0;
    let change = 0;
    for (let k = 1; k * GRID_DT < plan.horizon; k++) {
      const next = wrapA(rootAt(plan, k * GRID_DT).heading - rootAt(plan, (k - 1) * GRID_DT).heading) / GRID_DT / DEG;
      change = Math.max(change, Math.abs(next - rate));
      rate = next;
    }
    expect(change).toBeLessThan(((6 * 180) / 0.8 ** 2) * GRID_DT * 1.5);
    expectClean(plan);
  });

  it('the heading waits for the feet: at most a hip turn ahead of them, with as many pairs as the turn needs, and the delay is reported', () => {
    for (const [deg, pairs] of [
      [50, 1],
      [90, 2],
      [150, 3],
      [180, 4],
    ] as const) {
      const plan = synthetic(standing('turn', deg));
      expect(plan.stances.filter((s) => s.kind === 'turn').length / 2, `${deg}°`).toBe(pairs);
    }
    const slow = synthetic(standing('turn', 180)).issues.find((i) => i.code === 'turn-slow')!;
    expect(slow.value).toBeGreaterThan(90);
    expect(slow.detail).toMatch(/behind its authored turn/);
    expect(synthetic(standing('turn', 50)).issues).toEqual([]);
  });

  // regression: the closing feet were opened 30 degrees toward a turn up to 1.2 s ahead, and a turn over opened feet had
  // to start away from them: 12 small steps over 6 s instead of 4 steps over 1.8 s
  it('a turn after a walk takes at most one pair of steps more than the same turn from standing', () => {
    const settled = (plan: CharacterPlan, deg: number, from: number) => {
      let t = plan.horizon;
      while (t > from && Math.abs(wrapA(rootAt(plan, t).heading - deg * DEG)) < 2 * DEG) t -= 0.01;
      return t - from;
    };
    const steps = (plan: CharacterPlan) => plan.stances.filter((s) => s.kind === 'turn').length;
    const L = synthetic(standing('stare', 90)).body.legLength;
    const pair = turnPairTime(L, PLAN_WALK) + 0.1;
    for (const deg of [90, 135]) {
      const still = synthetic(standing('stare', deg));
      for (const speed of [0.5, 1])
        for (const lead of [0, 0.3, 0.6, 1, 1.4]) {
          const start = 0.5 + 1.2 / speed + lead;
          const plan = synthetic({
            actions: [
              { clip: 'walk', start: 0.5, speed, path: [[0, 0, 1.2]] },
              { clip: 'stare', start, target: toward(deg, 1.2) },
            ],
            horizon: 20,
          });
          const name = `${deg}° ${lead} s after a walk at ${speed} m/s`;
          expect(steps(plan), name).toBeLessThanOrEqual(steps(still) + 2);
          expect(settled(plan, deg, start), name).toBeLessThan(settled(still, deg, 0.5) + pair);
          expect(twist(plan), name).toBeLessThanOrEqual(PLAN_WALK.hipTwistMax + 1e-3);
          expect(plan.issues.filter((i) => i.code === 'hip-twist')).toEqual([]);
        }
    }
  });

  it('a turn inside the hip range keeps the authored heading and the feet stand still', () => {
    const plan = synthetic(standing('stare', 15));
    expect(plan.stances.every((s) => s.kind === 'stand')).toBe(true);
    for (let t = 0; t < 2; t += 0.05) {
      const u = Math.min(1, Math.max(0, (t - 0.5) / 0.8));
      const w = Math.min(1, Math.max(0, (t - 0.5) / ACTION_BLEND));
      const smooth = (x: number) => x * x * (3 - 2 * x);
      expect(Math.abs(rootAt(plan, t).heading / DEG - 15 * smooth(u) * smooth(w))).toBeLessThan(1e-3);
    }
  });

  it('hipTwist measures each planted leg on its own, only while it is planted', () => {
    const plan = synthetic(standing('turn', 50));
    const [L0, L1] = plan.stances.filter((s) => s.side === 'L');
    const from = (t0: number, t1: number, deg: number) => hipTwist([L0, L1], () => deg * DEG, t0, t1).angle / DEG;
    expect(from(0, L0.to, 40)).toBeCloseTo(40, 6);
    expect(from(L1.hs, 6, 40)).toBeCloseTo(L1.footprint.yaw / DEG - 40, 6);
    expect(from(L0.to + GRID_DT, L1.hs - GRID_DT, 40)).toBe(0);
    // also at the exact landing and lift, which lie between grid instants: a heading that turns away from there on
    const off = (at: number) => Math.abs(at / GRID_DT - Math.round(at / GRID_DT));
    expect(off(L1.hs)).toBeGreaterThan(0.01);
    expect(off(L0.to)).toBeGreaterThan(0.01);
    const landing = hipTwist([L1], (t) => L1.footprint.yaw + (36 - 200 * (t - L1.hs)) * DEG, 0, L1.hs + 0.1);
    expect(landing.angle / DEG).toBeCloseTo(36, 6);
    expect(landing.t).toBe(L1.hs);
    const lift = hipTwist([L0], (t) => L0.footprint.yaw + (36 - 200 * Math.abs(L0.to - t)) * DEG, L0.to - 0.1, 6);
    expect(lift.angle / DEG).toBeCloseTo(36, 6);
  });
});

describe('speeds and the speed band', () => {
  it('step length and cadence grow with speed; the plan walks every speed of the band', () => {
    let prev = { step: 0, cad: 0 };
    for (const v of [0.3, 0.5, 0.8, 1.0, 1.3]) {
      const plan = straight(5, v, 0.5, { horizon: 30 });
      const w = plan.walks[0];
      const L = plan.body.legLength;
      expect(stepLength(w.cruise, L)).toBeGreaterThan(prev.step);
      expect(cadence(w.cruise, L)).toBeGreaterThan(prev.cad);
      prev = { step: stepLength(w.cruise, L), cad: cadence(w.cruise, L) };
      expect(plan.issues.filter((i) => i.code === 'speed-band')).toEqual([]);
      expectClean(plan);
    }
  });

  it('speeds outside [0.30, v_max] are reported (and walked at the band edge)', () => {
    expect(straight(3, 0.05, 0.5, { horizon: 30 }).issues.map((i) => i.code)).toContain('speed-band');
    expect(straight(6, 2.5, 0.5).issues.map((i) => i.code)).toContain('speed-band');
  });

  it('speedBand: the reach-limited top speed keeps the pelvis drop within maxDropFrac·H', () => {
    const input = syntheticInput({ actions: [] });
    const band = speedBand(input);
    expect(band.min).toBe(PLAN_WALK.minSpeed);
    expect(band.max).toBeGreaterThan(1.0);
    expect(band.max).toBeLessThanOrEqual(PLAN_WALK.maxSpeed);
    const at = straight(7, band.max * 0.999, 0, { horizon: 10 });
    for (const d of DRAWERS) expect(at.reach[d].maxDropFrac).toBeLessThanOrEqual(PLAN_WALK.maxDropFrac);
  });
});

describe('the reach and cadence rules of every walk (K8, K9, F7)', () => {
  // regression: the band was measured on one 7 m walk, so band-legal walks dropped the pelvis by up to 7.5 % of the
  // height and were stepped at up to 1.32 × the cadence of their speed, without an issue
  const reachDrop = (p: CharacterPlan) => Math.max(...DRAWERS.map((d) => p.reach[d].maxDropFrac));
  const walk = (height: number, speed: number, path: V3[]) => synthetic({ height, actions: [{ clip: 'walk', start: 0.5, speed, path }], horizon: 12 });
  const corner62: V3[] = [
    [0, 0, 2.5],
    [2.5 * Math.sin(62 * DEG), 0, 2.5 + 2.5 * Math.cos(62 * DEG)],
  ];
  it.each<[string, number, number, V3[]]>([
    ['corner 62° at the band top, H 1.5 (was 7.49 % H)', 1.5, 1.44, corner62],
    ['2 m at the band top, H 1.5 (was 5.95 %)', 1.5, 1.44, [[0, 0, 2]]],
    ['1.6 m at the band top, H 1.62 (was 7.91 %)', 1.62, 1.72, [[0, 0, 1.6]]],
    ['3 m at the band top, H 1.75 (was 4.17 %)', 1.75, 1.42, [[0, 0, 3]]],
    ['0.7 m at 1.0 m/s (was 4.27 %, κ 0.805)', 1.75, 1.0, [[0, 0, 0.7]]],
    ['0.9 m at 1.0 m/s (was κ 1.187)', 1.75, 1.0, [[0, 0, 0.9]]],
    ['0.2 m at 0.5 m/s (was κ 1.319)', 1.75, 0.5, [[0, 0, 0.2]]],
  ])('%s: the plan repairs it', (_name, height, speed, path) => {
    const plan = walk(height, speed, path);
    const [w] = plan.walks;
    expect(plan.issues.map((i) => i.code).filter((c) => c !== 'arrival-shift')).toEqual([]);
    expect(w.cadenceScale).toBeGreaterThanOrEqual(PLAN_WALK.cadenceScale[0] - 1e-9);
    expect(w.cadenceScale).toBeLessThanOrEqual(PLAN_WALK.cadenceScale[1] + 1e-9);
    expect(reachDrop(plan)).toBeLessThanOrEqual(PLAN_WALK.maxDropFrac + 1e-9);
    expect(w.reachDrop).toBeCloseTo(reachDrop(plan), 4);
    // the authored speed stays inside its range; what the repair costs is the published arrival
    expect(w.cruiseRatio).toBeGreaterThanOrEqual(PLAN_WALK.arrivalScale[0] - 1e-9);
    if (Math.abs(w.arrivalShift) > 1e-3) expect(plan.issues.map((i) => i.code)).toContain('arrival-shift');
    // a walk under 1 m takes a template: the closing pair, or one step before it
    if (w.length < PLAN_WALK.templateBelow) expect([2, 3]).toContain(w.steps);
    expectClean(plan);
  });

  it('a walk that needs no repair keeps its cruise, steps and arrival', () => {
    const [w] = straight(4, 1.0, 0.5).walks;
    expect([w.steps, w.arrivalShift]).toEqual([8, 0]);
    expect(w.tArrive).toBeCloseTo(4.75, 9);
  });

  it('a walk that cannot be repaired is a reach issue with its drop, never silent', () => {
    // a pelvis held 0.3 m behind the feet while walking (what a recoil does): no step count or cruise fixes it
    const n = 12 * 240 + 1;
    const acting = { t0: 0, dt: GRID_DT, drop: Array(n).fill(0), back: Array(n).fill(0.3), side: Array(n).fill(0), bob: Array(n).fill(0) };
    const plan = synthetic({ actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 4]] }], horizon: 12, acting });
    const reach = plan.issues.filter((i) => i.code === 'reach');
    expect(reach).toHaveLength(1);
    expect(reach[0].detail).toMatch(/^walk at 0\.5s needs a pelvis drop of \d+\.\d % of the height to reach its footprints \(limit 4 %\)$/);
    expect(reach[0].value).toBeGreaterThan(PLAN_WALK.maxDropFrac);
  });
});

describe('floor heights and levels', () => {
  it('on a raised floor the footprints sit at its height and the metrics hold against it', () => {
    const floor = () => ({ y: 0.4, level: 'platform', single: true });
    const plan = synthetic({ at: [0, 0.4, 0], actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0.4, 3]] }], floor });
    expect(plan.stances.every((s) => Math.abs(s.footprint.origin[1] - 0.4) < 1e-9)).toBe(true);
    expectClean(plan, () => 0.4);
  });

  it('a walk over a step has a print before and after it; one too high for a step is reported as stairs, a placement off the floor as off-floor', () => {
    const step =
      (dy: number): FloorSampler =>
      (_x, z) =>
        z < 1.5 ? { y: 0, level: 'floor', single: true } : { y: dy, level: 'step-1', single: true };
    const over = (dy: number) => synthetic({ actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, dy, 3]] }], floor: step(dy) });
    expect(over(0.18).issues.filter((i) => i.code !== 'arrival-shift')).toEqual([]);
    expect(new Set(over(0.18).stances.map((s) => s.footprint.level))).toEqual(new Set(['floor', 'step-1']));
    expect(over(0.25).issues.map((i) => i.code)).toContain('stairs');
    const none = () => ({ y: null, level: 'none', single: true });
    expect(synthetic({ actions: [], floor: none as never }).issues.map((i) => i.code)).toContain('off-floor');
  });

  /** Deepest point of the drawn foot (whole outline, both drawers) under the floor at its own place (m), at 120 Hz. */
  const deepest = (plan: CharacterPlan, floor: FloorSampler) => {
    let worst = 0;
    for (const d of DRAWERS)
      for (let k = 0; k <= plan.horizon * 120; k++)
        for (const foot of Object.values(sampleAt(plan, k / 120, d).feet)) for (const p of footOutline(foot, plan.drawers[d].foot)) worst = Math.max(worst, (floor(p[0], p[2]).y ?? -Infinity) - p[1]);
    return worst;
  };
  const codesAt = (plan: CharacterPlan) => plan.issues.filter((i) => i.code !== 'arrival-shift').map((i) => i.code);

  it('a footprint needs the floor under its whole sole: the tips of a closing stance in a platform are refused (K1, lab-interior)', () => {
    // regression: only the ankle's place was asked, so both tips stood 120 mm inside the receiver platform with no issue
    const lab = floorSampler('lab-interior');
    const to = (z: number) => synthetic({ at: [0, 0, 1.2], actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, z]] }], floor: lab, horizon: 8 });
    const into = to(-0.95);
    expect(deepest(into, lab)).toBeGreaterThan(0.1);
    const found = into.issues.filter((i) => i.code === 'uneven-floor' && /^footprint/.test(i.detail));
    expect(found).toHaveLength(2);
    expect(found[0].value).toBeCloseTo(0.12, 6);
    // the platform's side slants: a walk that ends 50 mm earlier has its tips in the slant only, and is refused as well
    const slant = to(-0.9).issues.filter((i) => i.code === 'uneven-floor' && /^footprint/.test(i.detail));
    expect(slant).toHaveLength(2);
    expect(slant[0].value).toBeGreaterThan(0.05);
    expect(slant[0].value).toBeLessThan(0.12);
    const before = to(-0.8);
    expect(codesAt(before)).toEqual([]);
    expect(deepest(before, lab)).toBeLessThan(1e-3);
  });

  it('a swing clears the highest floor under it, or is refused (K1, F_max)', () => {
    // regression: the swing knew only the heights of its two footprints and went 36 mm into a 60 mm strip between them
    const strip =
      (z: number, h: number): FloorSampler =>
      (_x, q) =>
        q > z && q < z + 0.06 ? { y: h, level: 'strip', single: true } : { y: 0, level: 'floor', single: true };
    const over = (floor: FloorSampler) => synthetic({ actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0, 4]] }], floor, horizon: 8 });
    const flat = PLAN_WALK.clearance * over(flatFloor).body.legLength;
    for (const h of [0.03, 0.06]) {
      const floor = strip(1.4, h);
      const plan = over(floor);
      expect(codesAt(plan)).toEqual([]);
      expect(deepest(plan, floor)).toBeLessThan(1e-3);
      const raised = plan.stances.filter((s) => s.swing && s.swing.clearance > flat + 1e-9);
      expect(raised.length).toBeGreaterThan(0);
      for (const s of raised) expect(s.swing!.floorMax).toBe(h);
      expectClean(plan, (x, z) => floor(x, z).y!);
    }
    // too high to step over, and one the landing foot rolls into: refused, never silent
    for (const floor of [strip(1.4, 0.12), strip(1.55, 0.06)]) expect(codesAt(over(floor))).toContain('uneven-floor');
    // a hole in the floor under a swing
    const hole: FloorSampler = (_x, q) => (q > 1.4 && q < 1.46 ? { y: null, level: 'none', single: true } : { y: 0, level: 'floor', single: true });
    expect(codesAt(over(hole))).toEqual(['off-floor', 'off-floor']);
  });

  /** Deepest place of the heel, ball and tip lines (across the whole sole, every 2 mm, at 480 Hz) under the floor (m). */
  const deepestLine = (plan: CharacterPlan, floor: FloorSampler) => {
    let worst = 0;
    for (const d of DRAWERS)
      for (let k = 0; k <= plan.horizon * 480; k++)
        for (const foot of Object.values(sampleAt(plan, k / 480, d).feet)) {
          const g = plan.drawers[d].foot;
          const p = footPointsOf(foot, g);
          // the foot never rolls, so its left axis is horizontal: forward (heel to tip) turned by 90 degrees
          const [fx, fz] = [p.tip[0] - p.heel[0], p.tip[2] - p.heel[2]];
          const n = Math.hypot(fx, fz);
          for (const [x, y, z] of [p.heel, p.ball, p.tip])
            for (let l = -g.halfWidth; l <= g.halfWidth; l += 0.002) worst = Math.max(worst, (floor(x + (fz / n) * l, z - (fx / n) * l).y ?? -Infinity) - y);
        }
    return worst;
  };

  it('a foot that passes the corner of a plinth clears it, or the walk is refused (biotech-lab)', () => {
    // regression: a swing was checked at 48 instants with points 20 mm apart along and 47 mm apart across the sole, so
    // these walks past the tank plinth had no issue and a foot up to 5.8 mm in its corner
    const lab = floorSampler('biotech-lab');
    const past = (height: number, at: V3, to: V3) => synthetic({ height, gait: 0.95, at, actions: [{ clip: 'walk', start: 0, speed: 1.1, path: [to] }], horizon: 5, floor: lab });
    for (const over of [past(1.7, [4.06, 0, -5.017], [5.693, 0, -6.651]), past(1.75, [3.89, 0, -4.847], [5.693, 0, -6.651])]) {
      expect(codesAt(over)).toEqual([]);
      expect(over.stances.some((s) => s.swing && s.swing.floorMax === 0.12)).toBe(true);
      expect(deepestLine(over, lab)).toBeLessThan(1e-3);
    }
    // started 28 mm further back, a foot comes down where the corner is
    expect(codesAt(past(1.75, [3.87, 0, -4.827], [5.693, 0, -6.651]))).toEqual(['uneven-floor']);
  });

  it('a post beside the path is seen whatever its place under the foot (30 mm wide, 50 mm high)', () => {
    // regression: a post between the rows of outline points or between two instants was missed: up to 46.6 mm in the foot
    const post =
      (x: number, z: number): FloorSampler =>
      (p, q) =>
        p > x && p < x + 0.03 && q > z && q < z + 0.03 ? { y: 0.05, level: 'post', single: true } : { y: 0, level: 'floor', single: true };
    const by = (floor: FloorSampler) => synthetic({ actions: [{ clip: 'walk', start: 0.4, speed: 1.2, path: [[0, 0, 3]] }], floor, horizon: 4.9 });
    let refused = 0;
    let raised = 0;
    for (const x of [0.056, 0.07, 0.09])
      for (const z of [0.78, 0.79, 0.9, 1.05, 1.2]) {
        const floor = post(x, z);
        const plan = by(floor);
        if (codesAt(plan).includes('uneven-floor')) refused++;
        else {
          expect(deepestLine(plan, floor), `post at ${x}, ${z}`).toBeLessThan(1e-3);
          if (plan.stances.some((s) => s.swing && s.swing.floorMax === 0.05)) raised++;
        }
      }
    expect(refused).toBeGreaterThan(0);
    expect(raised).toBeGreaterThan(0);
  });

  it('two named levels at one height are one floor, not stairs (the control centre landing and tier C, ARCHIVE 003 S01)', () => {
    // regression: the first plan compared level names, so walking from the entrance landing onto tier C (both +0.7 m)
    // was reported as stairs
    const named = (_x: number, z: number) => (z < 1.5 ? { y: 0.7, level: 'entrance landing', single: true } : { y: 0.7, level: 'tier C', single: true });
    const plan = synthetic({ at: [0, 0.7, 0], actions: [{ clip: 'walk', start: 0.5, speed: 1, path: [[0, 0.7, 3]] }], floor: named });
    expect(plan.issues.map((i) => i.code)).not.toContain('stairs');
    expectClean(plan, () => 0.7);
  });
});

describe('bodies and drawers', () => {
  it.each([1.5, 1.95])('height %s m', (height) => {
    expectClean(
      synthetic({
        height,
        actions: [
          {
            clip: 'walk',
            start: 0.5,
            speed: 1,
            path: [
              [0, 0, 3],
              [1.5, 0, 4.5],
            ],
          },
        ],
      }),
    );
  });

  it('a measured identity leg gets its own pelvis and push-off, and stays clean', () => {
    const identity = { hipHeight: 0.95, thigh: 0.45, shin: 0.43, ankleHeight: 0.085, hipHalfWidth: 0.09 };
    const plan = synthetic({ identity, actions: [{ clip: 'walk', start: 0.5, speed: 1.1, path: [[0, 0, 4]] }] });
    expect(plan.drawers.identity.foot.source).toBe('estimated');
    expect(plan.pelvis.identity.y).not.toEqual(plan.pelvis.procedural.y);
    expectClean(plan);
  });

  it('heelPivot is the lowest envelope point at θ_HS for both drawers', () => {
    const plan = straight(3, 1, 0.5);
    for (const d of DRAWERS) {
      const g = plan.drawers[d].foot;
      expect(lowestAt(g.envelope.foot, PLAN_WALK.heelStrike * DEG)).toEqual(g.heelPivot);
    }
  });
});

describe('determinism', () => {
  it('sampleAt is stateless: any order, any fps, and a JSON round trip give the same numbers', () => {
    const plan = synthetic(CORNER_62);
    const copy = JSON.parse(JSON.stringify(plan)) as CharacterPlan;
    const times = Array.from({ length: 200 }, (_, k) => (k * 7) / 240);
    const fwd = times.map((t) => sampleAt(plan, t, 'procedural'));
    const back = [...times]
      .reverse()
      .map((t) => sampleAt(copy, t, 'procedural'))
      .reverse();
    expect(JSON.stringify(back)).toBe(JSON.stringify(fwd));
    // 24 fps frame k and 48 fps frame 2k are the same instant
    for (let k = 0; k < 100; k++) expect(JSON.stringify(sampleAt(plan, k / 24, 'identity'))).toBe(JSON.stringify(sampleAt(plan, (2 * k) / 48, 'identity')));
  });

  it('building twice gives the same plan', () => {
    expect(JSON.stringify(synthetic(S06))).toBe(JSON.stringify(synthetic(S06)));
  });
});

describe('regressions (each assertion also measured on the motion it was found on, where it fails)', () => {
  /** That motion: half a second of start, then the authored speed `v` until the path ends, whatever the action's `end`. */
  const deadStop = (t: number, v: number, length: number): V3 => {
    const e = Math.max(0, t - 0.5);
    return [0, 0, Math.min(length, e < 0.5 ? v * e * e : v * (e - 0.25))];
  };

  it('RC-04: the root speed changes by at most (π/2)·v′/Td/fps per frame at 24 fps (no dead stop)', () => {
    const fps = 24;
    const plan = straight(4, 1.0, 0.5);
    const w = plan.walks[0];
    // the ramps the design asks for, written out here: a bound taken from the plan's own ramps would pass any ramp (F6)
    const ramp = Math.min(0.9, Math.max(0.5, 0.7 * Math.sqrt(w.cruise)));
    const bound = ((Math.PI / 2) * w.cruise) / ramp / fps;
    expect(Math.abs(w.cruise - 1)).toBeLessThanOrEqual(0.15 + 1e-9);
    expect(w.accel).toBeGreaterThanOrEqual(ramp - 1e-9);
    expect(w.decel).toBeGreaterThanOrEqual(ramp - 1e-9);
    const speeds = (pos: (t: number) => V3) => {
      const out: number[] = [];
      for (let f = 0; f < 8 * fps; f++) {
        const a = pos(f / fps);
        const b = pos((f + 1) / fps);
        out.push(Math.hypot(b[0] - a[0], b[2] - a[2]) * fps);
      }
      return out;
    };
    const maxStep = (v: number[]) => Math.max(...v.slice(1).map((x, i) => Math.abs(x - v[i])));
    expect(maxStep(speeds((t) => rootAt(plan, t).position))).toBeLessThanOrEqual(bound * 1.05);
    // the bound tells ramps apart: the same walk with 0.30 s ramps breaks it (every phase of the frames against the ramp)
    const s = (t: number, T: number) => (t <= 0 ? 0 : t < T ? (w.cruise / 2) * (t - (T / Math.PI) * Math.sin((Math.PI * t) / T)) : w.cruise * (t - T / 2));
    for (let phase = 0; phase < 1; phase += 0.1) {
      expect(maxStep(speeds((t) => [0, 0, s(t - 0.5 - phase / fps, 0.3)]))).toBeGreaterThan(bound * 1.05);
      expect(maxStep(speeds((t) => [0, 0, s(t - 0.5 - phase / fps, ramp)]))).toBeLessThanOrEqual(bound * 1.05);
    }
    expect(maxStep(speeds((t) => deadStop(t, 1, 4)))).toBeGreaterThan(bound * 3);
  });

  it('RC-05: a walk with `end` comes to rest at `end` at its last point; the root never glides after it', () => {
    const opts: SyntheticOpts = { actions: [{ clip: 'walk', start: 0.5, end: 6.5, speed: 1, path: [[0, 0, 6]] }], horizon: 9 };
    const plan = synthetic(opts);
    expect(plan.walks[0].tArrive).toBeCloseTo(6.5, 9);
    expect(plan.walks[0].arrivalShift).toBe(0);
    const glide = (pos: (t: number) => V3) => {
      const p0 = pos(6.5);
      let g = 0;
      for (let t = 6.5; t <= 9; t += 1 / 30) g = Math.max(g, Math.hypot(pos(t)[0] - p0[0], pos(t)[2] - p0[2]));
      return g;
    };
    expect(glide((t) => rootAt(plan, t).position)).toBe(0);
    expect(rootAt(plan, 6.5).position).toEqual([0, 0, 6]);
    expect(glide((t) => deadStop(t, 1, 6))).toBeGreaterThan(0.2);
  });

  it('RC-18 and archive-001 S06: walk-end facing has no one-frame heading step; arrival keeps 3.38 s; the closing step yaws toward the core', () => {
    const fps = 30;
    const plan = synthetic(S06);
    const w = plan.walks[0];
    expect(w.startTurn).toBe(0);
    // the arrival start + L/v + 0.25 = 3.378 s is kept (cruise 1.149·v)
    expect(w.tArrive).toBeCloseTo(Math.hypot(0.45, 2.35) / (0.85 * S06.gait!) + 0.25, 9);
    expect(Math.abs(w.tArrive - 3.38)).toBeLessThan(3e-3);
    expect(w.cruiseRatio).toBeLessThanOrEqual(PLAN_WALK.arrivalScale[1] + 1e-9);
    // ω: the faster of walking turns and the facing turn (smoothstep peak 1.5·Δ/0.8 s)
    const pathHeading = Math.atan2(0.45, -2.35);
    const toCore = Math.atan2(CORE[0] - 0.85, CORE[2] + 0.75);
    const omega = Math.max(PLAN_WALK.maxTurnWalking * DEG * cadence(w.cruise, plan.body.legLength), (1.5 * Math.abs(wrapA(toCore - pathHeading))) / 0.8);
    const step = (h: (t: number) => number) => {
      let m = 0;
      for (let f = 0; f < 4.2 * fps; f++) m = Math.max(m, Math.abs(wrapA(h((f + 1) / fps) - h(f / fps))));
      return m;
    };
    expect(step((t) => rootAt(plan, t).heading)).toBeLessThanOrEqual((omega / fps) * 1.05);
    // what this was found on: a turn that had run for 0.6 s when the walk ended and let the heading follow it
    const late = (t: number) => pathHeading + (t < w.tArrive ? 0 : wrapA(toCore - pathHeading) * smoothstep(0, 0.8, t - w.tArrive + 0.6));
    expect(step(late)).toBeGreaterThan((omega / fps) * 2);
    // the closing footprints turn toward the core
    for (const s of plan.stances.filter((x) => x.kind === 'closing')) expect(Math.abs(wrapA(s.footprint.yaw - toCore))).toBeLessThan(Math.abs(wrapA(pathHeading - toCore)));
    expectClean(plan);
  });
});

describe('plan samples', () => {
  it('the root of a sample is the plan root and the feet are the planned feet', () => {
    const plan = synthetic(CORNER_62);
    for (const t of [0, 1, 2.2, 3.7, 6]) {
      const s = sampleAt(plan, t, 'procedural');
      expect(s.root).toEqual(rootAt(plan, t).position);
      for (const side of ['L', 'R'] as const) {
        const f = s.feet[side];
        expect(f.stance === null).toBe(f.phase === 'swing');
        if (f.stance !== null) expect(plan.stances[f.stance].side).toBe(side);
      }
    }
  });
});
