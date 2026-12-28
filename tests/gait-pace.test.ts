/**
 * What an author gives a walk (its speeds, its end, what comes after it), as rules over a random family of scenes: one to three speeds from 0.35 m/s to
 * a run, straight and round corners, from 0.15 m on, on and off the heading, with every figure of the library, before a kneel, a crouch or another walk.
 *
 * - No speed is lost in silence: the walk has it for a while where it was given, or the plan names it with the speed that it has there instead.
 * - Nothing is refused that a walk with the usual steps, or without a first or last speed that has no room, can do.
 * - No walk creeps.
 */
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { characters, type CharacterDef } from '../src/engines/character/characters.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { PLAN_WALK, planCharacter, rootAt, type CharacterPlan, type V3 } from '../src/engines/character/gait/index.js';
import { synthetic, syntheticInput, type SyntheticOpts } from './helpers/gait-fixtures.js';

/** One of the speeds of a walk: how fast (m/s), over how many metres of its path, how far the path turns before the next one (degrees). */
interface Part {
  speed: number;
  length: number;
  turn: number;
  run?: boolean;
}
interface Scene {
  who: CharacterDef;
  /** how far the character stands off the first stretch (degrees) */
  off: number;
  parts: Part[];
  start: number;
  /** start of a kneel or crouch after the walk, and the end of the shot */
  then?: { clip: 'kneel' | 'crouch-inspect'; start: number };
  shot?: number;
}

const people = Object.values(characters);
const pathOf = (parts: readonly Part[]): V3[] => {
  let [x, z, h] = [0, 0, 0];
  return parts.map((p) => {
    [x, z] = [x + p.length * Math.sin(h), z + p.length * Math.cos(h)];
    h += p.turn * DEG;
    return [x, 0, z];
  });
};
const planOf = (s: Scene): CharacterPlan => {
  const own = (v: number) => v / (s.who.gait ?? 1);
  const gait = (p: Part) => (p.run ? { gait: 'run' as const } : {});
  const pace = s.parts.slice(1).map((p, i) => ({ from: i, speed: own(p.speed), ...gait(p) }));
  const walk = { clip: 'walk', start: s.start, speed: own(s.parts[0].speed), ...gait(s.parts[0]), path: pathOf(s.parts), ...(pace.length ? { pace } : {}) };
  const actions = [walk, ...(s.then ? [{ ...s.then, end: s.then.start + 1.5 }] : [])] as SyntheticOpts['actions'];
  const asked = s.parts.reduce((t, p) => t + p.length / p.speed, s.start);
  const input = syntheticInput({ figure: s.who, rotationY: s.off * DEG, initialHeading: s.off * DEG, actions, horizon: asked + 12 });
  return planCharacter(s.shot === undefined ? input : { ...input, shotEnd: s.shot });
};
const REFUSED = ['pace-room', 'run-room', 'reach', 'acting-walk', 'kneel-room'];
/** What the validator refuses a scene for. */
const refusals = (s: Scene, plan: CharacterPlan): string[] => [
  ...plan.issues.filter((i) => REFUSED.includes(i.code)).map((i) => `${i.code}: ${i.detail}`),
  ...(s.shot !== undefined && plan.walks[plan.walks.length - 1].tArrive > s.shot + 1 / 30 ? ['later than the shot'] : []),
];
/** The scene with the walk that gives up what `less` says (params.ts walkWithout). */
const without = (s: Scene, less: Partial<typeof PLAN_WALK>): CharacterPlan => {
  const was = { ...PLAN_WALK };
  try {
    Object.assign(PLAN_WALK, less);
    return planOf(s);
  } finally {
    Object.assign(PLAN_WALK, was);
  }
};

/** Where a walk keeps one speed for a while: from when to when. */
const steady = (w: CharacterPlan['walks'][number]) => {
  const ramps = w.ramps ?? [];
  return [w.peak, ...ramps.map((r) => r.to)].map((v, i) => ({ v, t0: i === 0 ? w.tGo + w.accel : ramps[i - 1].t + ramps[i - 1].T, t1: ramps[i]?.t ?? w.tArrive - w.decel }));
};
/** The speeds of a scene that its walk does not have within `NEAR` of their stretch (15 % is what the arrival may take or give), and that no finding names. */
const NEAR = 0.25 + 0.02;
function lost(s: Scene, plan: CharacterPlan): string[] {
  const points: V3[] = [[0, 0, 0], ...pathOf(s.parts)];
  const from = (p: V3, i: number) => {
    const [a, b] = [points[i], points[i + 1]];
    const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
    const k = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[2] - a[2]) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(p[0] - a[0] - k * dx, p[2] - a[2] - k * dz);
  };
  return s.parts.flatMap((p, i) => {
    const kept = plan.walks.some((w) =>
      steady(w).some(({ v, t0, t1 }) => Math.abs(v / p.speed - 1) < 0.151 && Array.from({ length: 41 }, (_, k) => rootAt(plan, t0 + ((t1 - t0) * k) / 40).position).some((at) => from(at, i) < NEAR)),
    );
    const text = `${p.speed.toFixed(2)} m/s ${i === 0 ? 'from its start on' : `from path point ${i - 1} on`}`;
    const said = (x: CharacterPlan['issues'][number]) => x.code === 'pace-room' || (x.code === 'pace-shift' && x.value > 0.25) || (x.code === 'pace-lost' && x.detail.includes(text));
    return kept || s.parts.length === 1 || plan.issues.some(said) ? [] : [text];
  });
}

/** Scene `i` of the family. */
function scene(rnd: () => number, i: number): Scene {
  const u = (a: number, b: number) => a + (b - a) * rnd();
  const side = () => (rnd() < 0.5 ? -1 : 1);
  const who = people[Math.floor(rnd() * people.length)];
  const top = Math.min(1.7, 0.98 * Math.sqrt(who.height));
  const run = i % 5 === 0;
  const speeds = 1 + Math.floor(3 * rnd());
  const parts = Array.from({ length: run ? 3 : speeds }, (_, k): Part => {
    const turn = rnd() < 0.4 ? 0 : side() * (rnd() < 0.1 ? u(95, 160) : u(5, run ? 60 : 90));
    if (run && k === 1) return { speed: u(1.8, 2.9), length: u(2.4, 6), turn, run };
    return { speed: rnd() < 0.6 ? u(0.35, 0.95) : u(0.95, top), length: rnd() < 0.35 ? u(0.15, 0.9) : u(0.9, speeds === 1 ? 6 : 2.8), turn };
  });
  const off = rnd() < 0.7 ? 0 : side() * u(10, 110);
  const start = u(0, 0.6);
  // the time that the walk asks for, with that of its turns
  const time = parts.reduce((t, p) => t + p.length / p.speed + Math.abs(p.turn) * 0.006, start + 0.25 + Math.abs(off) * 0.008) + u(0, 0.6);
  const s: Scene = { who, off, parts, start };
  if (i % 3 === 0) return { ...s, shot: time };
  return i % 3 === 1 ? { ...s, then: { clip: rnd() < 0.7 ? 'kneel' : 'crouch-inspect', start: time } } : s;
}

describe('the speeds of a walk, its end and what follows it', () => {
  it('no speed is lost in silence, nothing is refused that the walk can do with less, and no walk creeps', () => {
    const rnd = prng(6601);
    const bad: string[] = [];
    for (let i = 0; i < 60; i++) {
      const s = scene(rnd, i);
      const plan = planOf(s);
      const refused = refusals(s, plan);
      const text = `${i}: ${JSON.stringify({ ...s, who: s.who.id })}`;
      if (!refused.length && s.then && plan.walks[plan.walks.length - 1].tArrive > s.then.start) bad.push(`${text}: still walks as the ${s.then.clip} begins, and is not refused`);
      if (!refused.length) for (const speed of lost(s, plan)) bad.push(`${text}: its ${speed} is lost, and nothing says so`);
      else
        for (const [name, less] of Object.entries({ 'the usual steps': { slowStep: 0, stopSteps: 0 }, 'its short ends left out': { slowStep: 0, stopSteps: 0, shortEnds: false } }))
          if (!refusals(s, without(s, less)).length) bad.push(`${text}: refused (${refused}), but not with ${name}`);
      for (const w of plan.walks) for (const { v } of steady(w)) if (w.length > 0.5 && v < 0.27) bad.push(`${text}: goes at ${v.toFixed(2)} m/s`);
    }
    expect(bad).toEqual([]);
  });

  const at = (who: string, speed: number) => speed / (characters[who].gait ?? 1);
  // regression: only the walk's own end and the shot counted, not what comes after it: the longer steps arrived too late for a kneel that the usual ones left
  // room for, and it was refused
  it.each([
    ['security-sec02', 0.55, 1.5, 0, 3.6],
    ['researcher-hb04', 0.5, 1.5, 45, 4.3],
  ])('%s at %s m/s over %s m, %s degrees off its heading, stands in time for a kneel at its authored start', (who, speed, length, off, start) => {
    for (const clip of ['kneel', 'crouch-inspect'] as const) {
      const s: Scene = { who: characters[who], off, parts: [{ speed, length, turn: 0 }], start: 0.3, then: { clip, start } };
      const plan = planOf(s);
      expect(refusals(s, plan)).toEqual([]);
      expect(plan.walks[0].tArrive).toBeLessThan(start);
    }
  });

  // regression: the walk was over for this at its arrival, for the standing after it 0.18 s later, when the closing foot is flat: neither saw such a kneel
  it('a kneel that ends while the closing foot comes down is refused: nobody would ever see it', () => {
    const walk = { clip: 'walk', start: 0.3, speed: 1.2, path: [[0, 0, 3]] };
    const plan = (...more: object[]) => synthetic({ actions: [walk, ...more] as SyntheticOpts['actions'], horizon: 8 });
    const { tArrive } = plan().walks[0];
    const codes = plan({ clip: 'kneel', start: tArrive - 1.4, end: tArrive + 0.1 }).issues.map((i) => i.code);
    expect(codes).toContain('acting-walk');
  });

  // regression: a last stretch too short for its ramp and its stop went with the run before it, without a word, and the run ended in the stop
  it('a run round a bend slows down to the walk that it is given behind it', () => {
    const plan = synthetic({
      figure: characters['researcher-hb04'],
      actions: [{ clip: 'walk', gait: 'run', start: 0.3, speed: at('researcher-hb04', 2.4), path: [[0, 0, 4], [0.875, 0, 5.516]], pace: [{ from: 0, speed: at('researcher-hb04', 1.1) }] }] as SyntheticOpts['actions'],
      horizon: 12,
    }); // prettier-ignore
    expect(plan.walks[0].ramps!.at(-1)!.to).toBeCloseTo(1.1, 6);
  });

  it('a speed without room between two corners is named, with the one the walk has there', () => {
    const plan = synthetic({
      actions: [{ clip: 'walk', start: 0.3, speed: 0.6, path: [[0, 0, 2], [0.6, 0, 2.3], [0.6, 0, 5]], pace: [{ from: 0, speed: 1.4 }, { from: 1, speed: 0.6 }] }] as SyntheticOpts['actions'],
      horizon: 14,
    }); // prettier-ignore
    const lost = plan.issues.filter((i) => i.code === 'pace-lost');
    expect(lost.map((i) => i.detail.replace(/\d\.\d\d m\/s there$/, 'v there'))).toEqual(['walk at 0.3s has no room for its 1.40 m/s from path point 0 on: it goes at v there']);
    expect(lost[0].value).toBeLessThan(1.4 * 0.85);
    expect(refusals({ who: people[0], off: 0, parts: [], start: 0.3 }, plan)).toEqual([]);
  });
});
