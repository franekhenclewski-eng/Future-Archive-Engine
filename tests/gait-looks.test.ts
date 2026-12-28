/**
 * Where the body turns when a figure looks at, points at or works at one thing after the other (docs/FOOT_CONTACT.md, Turns): what
 * holds for every such scene, checked on seeded families that contain the scenes in which it once did not. The planned rules of one
 * turn are in gait-transitions.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { GRID_DT, rootAt, type CharacterPlan } from '../src/engines/character/gait/index.js';
import { gazeOver, gazeTurn } from '../src/engines/character/gaze.js';
import { DEG } from '../src/engines/character/gait/frame.js';
import { synthetic, type SyntheticOpts } from './helpers/gait-fixtures.js';

/** a look at `deg` from `start` to `end` (s), or to the end of the shot */
type Look = [deg: number, start: number, end?: number];
interface Scene {
  seen: Look[];
  /** a walk straight ahead first: its speed (m/s) and length (m) */
  walk?: [speed: number, length: number];
  clip?: string;
  height?: number;
}

/** the turn from `a` to `b` the short way (degrees) */
const short = (a: number, b: number) => ((((b - a + 540) % 360) + 360) % 360) - 180;
const name = (s: Scene) => JSON.stringify([...(s.walk ? [{ walk: s.walk }] : []), ...s.seen]);
/** the last instant that is judged: what is asked for has ended, and the body has had the time for the longest turn */
const after = (s: Scene) => Math.max(...s.seen.map(([, start, end]) => end ?? start)) + 8;

function planOf(s: Scene): CharacterPlan {
  const z = s.walk?.[1] ?? 0;
  const walk = s.walk ? [{ clip: 'walk', start: 0.4, speed: s.walk[0], path: [[0, 0, z]] }] : [];
  const seen = s.seen.map(([deg, start, end]) => ({ clip: s.clip ?? 'stare', start, ...(end === undefined ? {} : { end }), target: [2 * Math.sin(deg * DEG), 1.3, z + 2 * Math.cos(deg * DEG)] }));
  const plan = synthetic({ height: s.height ?? 1.75, actions: [...walk, ...seen] as SyntheticOpts['actions'], horizon: after(s) + 0.5 });
  // (the validator warns of a turn that waits for its steps and of a walk that arrives later; anything else it refuses)
  expect(
    plan.issues.filter((i) => !['turn-slow', 'arrival-shift'].includes(i.code)),
    name(s),
  ).toEqual([]);
  return plan;
}
/** looks written as `120@1-3`: at 120° from 1 to 3 s (`120@1-` to the end of the shot) */
const looks = (text: string): Look[] =>
  text.split(' ').map((x) => {
    const [, deg, start, end] = /^(.+)@(.+)-(.*)$/.exec(x)!;
    return end ? [Number(deg), Number(start), Number(end)] : [Number(deg), Number(start)];
  });
const heading = (plan: CharacterPlan, t: number) => rootAt(plan, t).heading / DEG;
/** the heading every 1/30 s over [t0, t1] */
const headings = (plan: CharacterPlan, t0: number, t1: number) => {
  const h: number[] = [];
  for (let t = t0; t <= t1 + 1e-9; t += 8 * GRID_DT) h.push(heading(plan, t));
  return h;
};
const way = (h: readonly number[]) => h.slice(1).reduce((sum, x, i) => sum + Math.abs(x - h[i]), 0);
const round = (x: number) => Math.round(x * 100) / 100;
const pick = <T>(rnd: () => number, xs: readonly T[]) => xs[Math.min(xs.length - 1, Math.floor(rnd() * xs.length))];
/** `n` scenes of looks in a row, each on any side for 1.2 to 5 s, that overlap, touch or are up to 0.6 s apart */
function family(seed: number, n: number, count: (rnd: () => number) => number, open: boolean): Scene[] {
  const rnd = prng(seed);
  return Array.from({ length: n }, () => {
    const seen: Look[] = [];
    let at = 0.5 + rnd();
    for (let i = count(rnd); i > 0; i--) {
      const end = at + 1.2 + 3.8 * rnd();
      seen.push(i === 1 && open ? [Math.round(360 * rnd() - 180), round(at)] : [Math.round(360 * rnd() - 180), round(at), round(end)]);
      at = end + pick(rnd, [-0.5, -0.3, -0.1, 0, 0, 0.1, 0.2, 0.4, 0.6]);
    }
    return { seen, clip: pick(rnd, ['stare', 'point', 'press', 'type']), height: round(1.5 + 0.5 * rnd()) };
  });
}

/** the scenes in which the turning rate of the hips changes by 32°/s or more from one frame at 30 fps to the next */
function uneven(scenes: readonly Scene[]): string[] {
  const frame = Math.round(1 / 30 / GRID_DT);
  return scenes.flatMap((s) => {
    const plan = planOf(s);
    const h = Array.from({ length: Math.floor((after(s) - 3) / GRID_DT) }, (_, k) => heading(plan, k * GRID_DT));
    const rate = h.slice(1).map((x, k) => (x - h[k]) / GRID_DT);
    const change = rate.slice(frame).map((r, k) => Math.abs(r - rate[k]));
    const most = Math.max(...change);
    return most < 32 ? [] : [`${name(s)}: the rate changes by ${most.toFixed(1)}°/s in a frame at ${(change.indexOf(most) * GRID_DT).toFixed(2)} s`];
  });
}

describe('looks in a row', () => {
  it('the body ends facing what is still looked at at the end of the shot', () => {
    const scenes: Scene[] = [
      { seen: looks('120@1-3 -120@3-') },
      { seen: looks('120@0.5-2 -120@2-') },
      { seen: looks('168@1-2.1 -121@2-') },
      ...['point', 'press', 'type'].map((clip) => ({ seen: looks('-90@1-3 130@3-'), clip })),
      ...family(4101, 18, (rnd) => pick(rnd, [2, 2, 3]), true),
    ];
    const off = scenes.flatMap((s) => {
      const left = Math.abs(short(heading(planOf(s), after(s)), s.seen[s.seen.length - 1][0]));
      return left <= 0.01 ? [] : [`${name(s)}: ${left.toFixed(1)}°`];
    });
    expect(off).toEqual([]);
  });

  it('the body turns to each look: as far as turn steps take it in the time the look has', () => {
    const scenes: Scene[] = [
      { seen: looks('-120@1-4 120@4-7') },
      { seen: looks('-150@1-5 150@5-9') },
      { seen: looks('-150@1-5 90@5-9') },
      { seen: looks('-175@1-3.5 70@3.5-6') },
      { seen: looks('-110@2.85-4.35 75@4.95-7.45'), walk: [1, 2] },
      ...family(4102, 18, (rnd) => pick(rnd, [2, 3, 3]), false),
    ];
    const bad = scenes.flatMap((s) => {
      const plan = planOf(s);
      return s.seen.flatMap(([deg, start, end], i) => {
        // (its own time: until it ends or the next one takes over)
        const until = Math.min(end!, s.seen[i + 1]?.[1] ?? Infinity);
        const from = Math.abs(short(heading(plan, start), deg));
        const near = Math.min(...headings(plan, start, until).map((h) => Math.abs(short(h, deg))));
        // nearly 50° for each pair of steps (0.96 s) that it has the time for, and at least what the hips turn alone
        const turn = Math.max(15, 45 * Math.floor((until - start - 1.2) / 0.96));
        return near <= Math.max(5, from - turn) ? [] : [`${name(s)}: at ${deg}° from ${from.toFixed(0)}° to ${near.toFixed(0)}° off in ${(until - start).toFixed(1)} s`];
      });
    });
    expect(bad).toEqual([]);
  });

  // regression: a turn without the time for all of it was made in the most pairs of steps that fit, and those left the hips no time to lead: after a
  // walk, a look of 3.35 s at 150° turned the body by 72°, one of 3.2 s by 130°
  it('a look that lasts longer turns the body as far as a shorter one does', () => {
    const rnd = prng(4123);
    const scenes = [
      { speed: 1, deg: -150, start: 2.85 },
      ...Array.from({ length: 9 }, () => {
        const speed = round(0.6 + 0.7 * rnd());
        return { speed, deg: Math.round(pick(rnd, [-1, 1]) * (90 + 90 * rnd())), start: round(2 / speed + 0.1 + 0.8 * rnd()) };
      }),
    ];
    const bad = scenes.flatMap(({ speed, deg, start }) => {
      let [off, lasts] = [180, 0];
      for (let k = 28; k <= 84; k += 4) {
        const end = round(start + k / 20);
        const plan = planOf({ walk: [speed, 2], seen: [[deg, start, end]] });
        const now = Math.min(...headings(plan, start, end).map((h) => Math.abs(short(h, deg))));
        if (now > off + 10) return [`${deg}° at ${start} s after a walk at ${speed} m/s: ${lasts} s come within ${off.toFixed(0)}°, ${k / 20} s only within ${now.toFixed(0)}°`];
        if (now < off) [off, lasts] = [now, k / 20];
      }
      return [];
    });
    expect(bad).toEqual([]);
  });

  it('a body that has come round to a look sets off for the next one as the first lets go of it', () => {
    const rnd = prng(4106);
    const scenes: Scene[] = [
      { seen: looks('12@0.3-2.4 102@2.6-') },
      { seen: looks('18@0.5-3.5 -60@3.9-') },
      { seen: looks('45@0.5-3.5 130@3.9-') },
      ...Array.from({ length: 14 }, (): Scene => {
        // (one that the hips make alone, or one of a pair of steps)
        const first = pick(rnd, [-1, 1]) * (rnd() < 0.5 ? 10 + 8 * rnd() : 25 + 20 * rnd());
        const end = 3 + rnd();
        return {
          seen: [
            [round(first), 0.5, round(end)],
            [round(first + pick(rnd, [-1, 1]) * (30 + 135 * rnd())), round(end + pick(rnd, [-0.2, 0, 0.2, 0.4]))],
          ],
        };
      }),
    ];
    const late = scenes.flatMap((s) => {
      const plan = planOf(s);
      const [[a, , end], [b, start]] = s.seen;
      let there = after(s);
      while (Math.abs(short(heading(plan, there), b)) <= 5) there -= 1 / 60;
      // 50° for each pair of steps (0.96 s) from where the feet stand
      const pairs = Math.ceil((Math.abs(short(a, b)) + (Math.abs(a) <= 20 ? Math.abs(a) : 0)) / 50);
      const most = Math.min(start, end! - 0.4) + 0.96 * pairs + 0.05;
      return there <= most ? [] : [`${name(s)}: at ${there.toFixed(2)} s, not ${most.toFixed(2)}`];
    });
    expect(late).toEqual([]);
  });

  it('after the last look the body only turns back to its heading, the short way, and stays there', () => {
    const scenes: Scene[] = [
      { seen: looks('-120@1-4 120@4-7') },
      { seen: looks('-150@1-3 150@3-5') },
      { seen: looks('-175@1-3.5 70@3.5-6') },
      { seen: looks('-150@1-5 90@5-9') },
      ...[-100, -119.9, -120.1, -150].map((deg): Scene => ({
        seen: [
          [90, 1, 4],
          [deg, 3.6, 7],
          [0, 6.6, 10],
        ],
      })),
      ...family(4103, 18, (rnd) => pick(rnd, [2, 3, 3]), false),
    ];
    const bad = scenes.flatMap((s) => {
      const plan = planOf(s);
      const end = Math.max(...s.seen.map((x) => x[2]!));
      const h = headings(plan, end, after(s));
      const more = way(h) - Math.abs(short(h[0], 0));
      const left = Math.abs(short(h[h.length - 1], 0));
      // (a turn that is under way as the look ends comes to rest)
      return more <= 5 && left <= 0.01 ? [] : [`${name(s)}: ${way(h).toFixed(1)}° from ${h[0].toFixed(1)}°, ${left.toFixed(1)}° left`];
    });
    expect(bad).toEqual([]);
  });

  it('two looks the same way: the body goes on from the first to the second, not back in between', () => {
    const scenes: Scene[] = [
      { seen: looks('45@1-4 90@4-7') },
      { seen: looks('60@1-4 120@4-7') },
      { seen: looks('30@1-4 60@4-7') },
      ...[0.2, 0.4, -0.4].map((gap): Scene => ({
        seen: [
          [-60, 1, 4],
          [-120, round(4 + gap), 7],
        ],
      })),
      ...Array.from(
        { length: 10 },
        ((rnd) => () => {
          const side = pick(rnd, [-1, 1]);
          const [a, b] = [20 + 70 * rnd(), 25 + 60 * rnd()];
          const end = 2.8 + 2 * rnd();
          return {
            seen: [
              [round(side * a), 1, round(end)],
              [round(side * (a + b)), round(end + pick(rnd, [-0.4, -0.2, 0, 0, 0.2, 0.4])), round(end + 3.5)],
            ] as Look[],
          };
        })(prng(4104)),
      ),
    ];
    const bad = scenes.flatMap((s) => {
      const plan = planOf(s);
      const [[a, start], [b, , end]] = s.seen;
      // (its last 0.4 s are the way back already)
      const h = headings(plan, start, end! - 0.4).map((x) => x * Math.sign(b - a));
      const back = Math.max(0, ...h.map((x, i) => Math.max(...h.slice(0, i + 1)) - x));
      return back <= 1 ? [] : [`${name(s)}: ${back.toFixed(1)}° back`];
    });
    expect(bad).toEqual([]);
  });

  // regression: two actions at one place, or nearly, were two turns: the steps to each had to end with it, and the body stood still half way round to
  // what it looked at all the time (at 3.4 s 59° round to a look at 100°, not 86°), or never came nearer than 61° to what it worked at for 4 s
  it('things one after the other in about one direction: the body comes round to them as to one that lasts as long', () => {
    type Seen = { clip: string; start: number; end: number; target: [number, number, number] };
    const to = (deg: number, far: number): [number, number, number] => [round(far * Math.sin(deg * DEG)), 1.1, round(far * Math.cos(deg * DEG))];
    const look = (clip: string, start: number, end: number, target: Seen['target']): Seen => ({ clip, start: round(start), end: round(end), target });
    const stare = look('stare', 1, 7, [0.689, 1.1, -0.122]);
    const rnd = prng(4120);
    const scenes: Seen[][] = [
      [stare, look('press', 1.6, 2.4, stare.target)],
      [look('examine', 1, 5.12, to(-130, 0.75)), look('reach', 1.4, 2.54, to(-130, 0.75)), look('point', 3.35, 4.49, to(-130, 0.75))],
      ...Array.from({ length: 36 }, (_, i): Seen[] => {
        // at one place, or up to 8 or 20° apart; in a row, or short ones while a long one lasts
        const apart = [0, 8, 20][i % 3];
        const way = pick(rnd, [-1, 1]) * (40 + 120 * rnd());
        const far = 0.6 + rnd();
        const one = (start: number, end: number) => look(pick(rnd, ['press', 'type', 'reach', 'examine', 'point', 'stare']), start, end, to(way + apart * (rnd() - 0.5), far));
        let at = 0.5 + rnd();
        const seen = i % 2 ? [one(at, at + 4 + 2 * rnd())] : [];
        for (let k = 2; k > 0; k--) {
          if (i % 2) at += 0.3 + rnd();
          const end = at + 0.6 + 1.6 * rnd();
          seen.push(one(at, end));
          at = i % 2 ? end : end + pick(rnd, [-0.3, 0, 0, 0.2, 0.35]);
        }
        return seen;
      }),
    ];
    // the same soon after a walk, whose last steps begin the turn. Regression: a second thing a few degrees beside the first that began before the body had
    // come round to that one started the turn again: it came round to them up to 1.2 s later than to one look
    const walk = { clip: 'walk', start: 0.3, speed: 1, path: [[0, 0, 2]] };
    const ahead = (seen: Seen[]) => seen.map((x): Seen => ({ ...x, target: [x.target[0], x.target[1], round(x.target[2] + 2)] }));
    const soon: Seen[][] = [
      ahead([look('examine', 2.7, 10, [-0.698, 1.1, 0.049]), look('reach', 3, 3.8, [-0.689, 1.1, 0.122]), look('type', 4, 6, [-0.7, 1.1, -0.012])]),
      ahead([look('operate', 1.61, 7.11, to(-140, 0.8)), look('reach', 2.41, 3.21, to(-145, 0.8))]),
      ...Array.from({ length: 24 }, (_, i): Seen[] => {
        const way = pick(rnd, [-1, 1]) * (50 + 100 * rnd());
        const at = 2.3 + 0.7 * rnd();
        const one = (start: number, end: number, beside: number) => look(pick(rnd, ['press', 'type', 'reach', 'examine', 'operate']), start, end, to(way + beside, 0.8));
        const seen = [one(at, at + 4 + 2 * rnd(), 0)];
        for (let [k, x] = [i % 2, at + 0.3 + 0.7 * rnd()]; k >= 0; k--, x += 1.3) seen.push(one(x, x + 0.6 + 0.5 * rnd(), pick(rnd, [2, 5, 10]) * (2 * rnd() - 1)));
        return ahead(seen);
      }),
    ];
    const plan = (seen: Seen[], horizon: number, walks: boolean) => synthetic({ height: 1.75, actions: [...(walks ? [walk] : []), ...seen] as unknown as SyntheticOpts['actions'], horizon });
    const bad = [...scenes, ...soon].flatMap((seen) => {
      const walks = soon.includes(seen);
      const end = Math.max(...seen.map((x) => x.end));
      const deg = seen.map((x) => Math.atan2(x.target[0], x.target[2] - (walks ? 2 : 0)) / DEG).map((x, _, all) => all[0] + short(all[0], x));
      const farthest = deg.reduce((most, x) => (Math.abs(x) > Math.abs(most) ? x : most));
      const [row, one] = [plan(seen, end + 5, walks), plan([{ ...seen[0], end, target: seen[deg.indexOf(farthest)].target }], end + 5, walks)];
      const apart = Math.max(...deg) - Math.min(...deg);
      let [behind, when] = [0, 0];
      for (let t = seen[0].start; t < end - 0.4; t += 1 / 30) {
        // what counts now: the last one that began and has not let go, else the next one
        const runs = seen.filter((x) => x.start <= t && t < x.end - 0.4).sort((x, y) => x.start - y.start);
        const now = runs[runs.length - 1] ?? seen.filter((x) => x.start > t)[0];
        const more = Math.abs(short(heading(row, t), deg[seen.indexOf(now)])) - Math.abs(short(heading(one, t), farthest));
        if (more > behind) [behind, when] = [more, t];
      }
      // (things that are apart are on the way at other times, and a turn that goes on may be 10° less far round when one of them is over)
      return behind <= (apart < 0.5 ? 1 : apart + 10)
        ? []
        : [
            `${walks ? 'after a walk ' : ''}${JSON.stringify(seen.map((x) => [x.clip, x.start, x.end]))} at ${deg.map(Math.round).join('/')}°: ${behind.toFixed(0)}° behind one look at ${when.toFixed(1)} s`,
          ];
    });
    expect(bad).toEqual([]);
    const h = plan(scenes[0], 12, false);
    expect([2.2, 2.8, 3.4, 4].map((t) => Math.round(heading(h, t)))).toEqual([40, 63, 86, 100]);
  });

  // regression: in a pause of 0.5 to 1.2 s between two things that are done at one place the body stepped half way home and back, 50 to 70° there and
  // 50 to 70° back; or, with the next one on the other side, turned the long way round to home and came back all the way
  it('in a short pause the body does not turn away from what comes next', () => {
    const rnd = prng(4121);
    const scenes: Scene[] = [
      { seen: looks('90@1-3 90@3.6-5.6'), clip: 'press' },
      { seen: looks('169@6-9.46 -115@9.96-12.5'), clip: 'point' },
      { seen: looks('80@2.6-5 80@5.9-8'), walk: [1, 2], clip: 'type' },
      ...Array.from({ length: 36 }, (_, i): Scene => {
        const start = i % 3 ? 1 : 2.4 + 0.6 * rnd();
        const end = start + 1.6 + 2.4 * rnd();
        const next = end + 0.45 + 0.75 * rnd();
        const deg = Math.round(pick(rnd, [-1, 1]) * (30 + 140 * rnd()));
        // at the same place, or up to 165° from it on either side
        const then = i % 2 ? deg : Math.round(short(0, deg + 330 * (rnd() - 0.5)));
        const seen: Look[] = [
          [deg, round(start), round(end)],
          [then, round(next), round(next + 2)],
        ];
        return { seen, clip: pick(rnd, ['press', 'type', 'point', 'examine']), height: round(1.5 + 0.5 * rnd()), ...(i % 3 ? {} : { walk: [1, 2] as [number, number] }) };
      }),
    ];
    const away = scenes.flatMap((s) => {
      const plan = planOf(s);
      const [[deg, , end], [then, next]] = s.seen as [[number, number, number], Look];
      const found: string[] = [];
      let [near, most, when] = [Infinity, 0, 0];
      // how far it is from the next thing, the way from the last one; (a turn that is not over yet comes to rest first)
      const to = heading(plan, end - 0.4) + short(heading(plan, end - 0.4), deg) + short(deg, then);
      for (let t = end - 0.4; t < next + 1.5; t += 1 / 30) {
        const off = Math.abs(heading(plan, t) - to);
        near = Math.min(near, off);
        if (off - near > most) [most, when] = [off - near, t];
      }
      if (most > 5.5) found.push(`${name(s)}: ${most.toFixed(0)}° away from the next one again at ${when.toFixed(2)} s`);
      const steps = plan.stances.filter((x) => x.reason === 'turn-step' && x.hs > end && x.hs < next + 1).length;
      if (deg === then && steps && Math.abs(short(heading(plan, end - 0.4), deg)) < 1) found.push(`${name(s)}: ${steps} steps in between at one place`);
      return found;
    });
    expect(away).toEqual([]);
    // home is where it waits when that lies on the way, when the pause is longer, and when it sits down or kneels in between
    const waits = (s: Scene, t: number) => Math.round(Math.abs(heading(planOf(s), t)));
    expect(waits({ seen: looks('60@1-4 -80@5.1-7') }, 5.1)).toBe(0);
    expect(waits({ seen: looks('60@1-4 60@6.8-9') }, 6.6)).toBe(0);
    expect(waits({ seen: looks('0@1-4 90@5.1-7') }, 5.1)).toBe(0);
    // (187° by its own heading is no detour to 173° round its back)
    expect(Math.round(heading(planOf({ seen: looks('-81@1-4 106@4.7-8') }), 7.5))).toBe(106);
    const press = (start: number, end: number) => ({ clip: 'press', start, end, target: [0.69, 1.3, 0.4] });
    const kneels = synthetic({ height: 1.75, actions: [press(1, 3), { clip: 'kneel', start: 3.1, end: 4.1 }, press(4.15, 6)] as unknown as SyntheticOpts['actions'], horizon: 12 });
    expect([2.6, 3.7].map((t) => Math.round(heading(kneels, t)))).toEqual([60, 30]);
  });

  // regression: with the body kept at what comes next, a `look` in that pause, which only turns the head, stopped up to 50° short of its target
  it('something to look at in a short pause that the head does not reach from there brings the body home', () => {
    const to = (deg: number, far: number, y: number) => [far * Math.sin(deg * DEG), y, far * Math.cos(deg * DEG)];
    const seen = (hand: number, look: number, then = hand, lasts = 1) => {
      const actions = [
        { clip: 'press', start: 1, end: 4, target: to(hand, 0.7, 1.15) },
        { clip: 'look', start: 4, end: 4 + lasts, target: to(look, 2.5, 1.6) },
        { clip: 'press', start: 5, end: 7, target: to(then, 0.7, 1.15) },
      ];
      const plan = synthetic({ height: 1.75, actions: actions as unknown as SyntheticOpts['actions'], horizon: 15 });
      expect(plan.issues.filter((i) => i.code !== 'turn-slow')).toEqual([]);
      // how far the face stays off the target, for a head that turns 70° to a side, and where the body is farthest from the thing that the hands do
      const off = headings(plan, 4.3, 3.9 + lasts).map((h) => Math.max(0, Math.abs(short(h, look)) - 70));
      return { off: Math.round(Math.min(...off)), away: Math.round(Math.max(...headings(plan, 3.6, 5).map((h) => Math.abs(short(h, hand))))) };
    };
    // (the body comes 50° nearer in the time that it has)
    for (const [hand, look, then] of [
      [90, -40, 90],
      [90, -20, 90],
      [60, -60, 60],
      [-75, 30, -75],
      [90, 0, 90],
      [90, -30, 110],
    ])
      expect(seen(hand, look, then).off, `${hand}°, then a look at ${look}°, then ${then}°`).toBeLessThanOrEqual(10);
    // what the head does reach, what the body would not come nearer to at home, and what is over at once, leave the body where it is
    for (const [hand, look, lasts] of [
      [90, 30, 1],
      [90, 170, 1],
      [90, -40, 0.4],
    ])
      expect(seen(hand, look, hand, lasts).away, `${hand}°, then a look at ${look}° for ${lasts} s`).toBe(0);
  });

  // regression: right after a walk the hips alone made turns of almost 50° within half a second, at up to 170° a second, where something new began to
  // count before the feet could step
  it('hips that turn without a step do so no faster than 75° a second', () => {
    const rnd = prng(4122);
    const scenes: Scene[] = [
      { seen: looks('-53@3.1-4.1 -72@4.5-6.5 -124@6.5-7.3'), walk: [1.12, 2.4] },
      ...Array.from({ length: 40 }, (): Scene => {
        const speed = 0.7 + 0.6 * rnd();
        const length = 1.4 + 1.6 * rnd();
        const way = pick(rnd, [-1, 1]);
        const start = 0.4 + length / speed + 0.8 * rnd();
        const end = start + 0.8 + 0.7 * rnd();
        const next = end + pick(rnd, [0, 0.2, 0.4]);
        const deg = way * (30 + 40 * rnd());
        const seen: Look[] = [
          [Math.round(deg), round(start), round(end)],
          [Math.round(deg + way * 40 * rnd()), round(next), round(next + 1.5 + 2 * rnd())],
        ];
        return { seen, walk: [round(speed), round(length)], clip: pick(rnd, ['stare', 'examine', 'press']) };
      }),
    ];
    const fast = scenes.flatMap((s) => {
      const plan = planOf(s);
      const steps = plan.windows.filter((w) => w.reason === 'turn-step');
      // (hips that the walk's last steps have set going, or turn steps, may go on at that rate, but no faster)
      const flat = Math.max(...plan.stances.filter((x) => x.kind === 'closing').map((x) => x.ff));
      const found: string[] = [];
      let may = Infinity;
      for (let t = flat; t < after(s) - 3; t += 1 / 60) {
        const rate = Math.abs(heading(plan, t + 1 / 60) - heading(plan, t)) * 60;
        if (steps.some((w) => t > w.t0 - 1 / 60 && t < w.t1 + 1 / 60)) may = Infinity;
        else if (rate > may) found.push(`${name(s)}: ${rate.toFixed(0)}° a second at ${t.toFixed(2)} s`);
        if (may === Infinity || rate < may) may = Math.max(76, 1.03 * rate);
      }
      return found.slice(0, 1);
    });
    expect(fast).toEqual([]);
  });

  // regression: a first thing that is over as a walk ends set the body off at the pace of its whole turn, or cut that short for the next one, nearer or
  // beside it: the turning rate of the hips changed by up to 44°/s in one frame, after one look by 31°/s at most
  it('a thing that is over as a walk ends does not throw the body round to the next one', () => {
    const rnd = prng(4123);
    const scenes = Array.from({ length: 40 }, (_, i): Scene => {
      const walk: [number, number] = [round(0.6 + 0.7 * rnd()), round(1.5 + 2 * rnd())];
      const gate = planOf({ seen: looks('0@9-10'), walk }).walks[0].tArrive - 0.6;
      const side = pick(rnd, [-1, 1]);
      const deg = 70 + 80 * rnd();
      const over = gate + 0.15 + 0.1 * rnd();
      const seen: Look[] = [
        [Math.round(side * deg), round(gate - 0.4 * rnd()), round(over + 0.4)],
        [Math.round(side * (i % 2 ? deg - 3 : 30 + 50 * rnd())), round(over + 0.4), round(over + 3.5)],
      ];
      return { seen, walk, clip: pick(rnd, ['type', 'examine', 'press']) };
    });
    expect(uneven(scenes)).toEqual([]);
  });

  // regression: the heading jumped by up to 16° as the last of three looks let go of it, where the one before it was over within half a second
  it('the heading of looks in a row never jumps, however short they are and however soon one follows the other', () => {
    const rnd = prng(4109);
    const scenes: Scene[] = [
      { seen: looks('174@0.47-2.84 -127@3.8-4.26 -48@4.8-5.28') },
      { seen: looks('-97@0.43-3.25 155@3.76-4.46 27@5.03-5.44') },
      ...Array.from({ length: 60 }, (): Scene => {
        const times = [0.3 + 0.7 * rnd()];
        for (const [least, more] of [
          [0.8, 2.2],
          [0.41, 0.6],
          [0.4, 0.4],
          [0.41, 0.2],
          [0.4, 0.2],
        ])
          times.push(times[times.length - 1] + least + more * rnd());
        return { seen: [0, 2, 4].map((i): Look => [Math.round(360 * rnd() - 180), round(times[i]), round(times[i + 1])]), clip: 'point' };
      }),
    ];
    const jumps = scenes.flatMap((s) => {
      const plan = planOf(s);
      let [most, at] = [0, 0];
      let last = heading(plan, 0);
      for (let t = GRID_DT; t < after(s) - 3; t += GRID_DT) {
        const h = heading(plan, t);
        if (Math.abs(h - last) > most) [most, at] = [Math.abs(h - last), t];
        last = h;
      }
      // (240° a second)
      return most < 1 ? [] : [`${name(s)}: ${most.toFixed(1)}° in 1/240 s at ${at.toFixed(2)} s`];
    });
    expect(jumps).toEqual([]);
  });

  // regression: once the steps waited for the look they turn to, the turning rate of the hips changed by up to 81°/s from one frame to the
  // next on their way back from the look before it: they took the time for it, or made less of it, only where no step followed
  it('two looks in a row: the hips turn as evenly on their way back from the first as after a single look', () => {
    const rnd = prng(4112);
    const scenes: Scene[] = [
      { seen: looks('90@2.27-3.67 110@4.27-5.67'), walk: [0.9, 1.5] },
      { seen: looks('120@2.27-4.67 120@5.27-7.67'), walk: [0.9, 1.5] },
      { seen: looks('-164@2.6-3.86 170@4.5-6.5'), walk: [0.9, 1.8] },
      ...Array.from({ length: 40 }, (): Scene => {
        const speed = 0.6 + 0.6 * rnd();
        const length = 1.5 + 1.5 * rnd();
        const [deg, more] = [pick(rnd, [-1, 1]) * (60 + 90 * rnd()), pick(rnd, [-20, 0, 20])];
        const start = 0.4 + length / speed + 0.3 * rnd();
        const end = start + 1.4 + 1.2 * rnd();
        const next = end + 0.3 + 0.7 * rnd();
        return { seen: [[Math.round(deg), round(start), round(end)] as Look, [Math.round(deg + more), round(next), round(next + 1.4 + rnd())] as Look], walk: [round(speed), round(length)] };
      }),
    ];
    expect(uneven(scenes)).toEqual([]);
  });

  // regression: the way home had the same time whether the hips still turned toward the look or not, and 41 to 50°/s of their rate went in a frame
  it('a look that lets go as its walk ends: hips that still turn toward it turn back as evenly', () => {
    const scenes: Scene[] = [
      { seen: looks('30@1.55-2.75'), walk: [1.3, 1.5] },
      { seen: looks('30@1.9-2.9'), walk: [1, 1.5] },
      { seen: looks('30@2.71-3.71'), walk: [1.3, 3] },
      { seen: looks('60@3.4-4.4'), walk: [1, 3] },
    ];
    expect(uneven(scenes)).toEqual([]);
  });

  // regression: a turn to a look was planned to its end although the next one was already there, and what the body was asked for after that was
  // asked from where it should have been by then: it went on turning to a look that was over, by up to 150° and once all the way round
  it('the body only ever turns to what counts now, by the shorter way, and stays with it', () => {
    const rnd = prng(4113);
    const scenes: Scene[] = [
      { seen: looks('150@3.55-5.05 0@5.45-7.45'), walk: [1.07, 3] },
      { seen: looks('150@1-2.2 0@2.6-4.6') },
      { seen: looks('123@3.74-5.19 -71@5.59-8.43'), walk: [0.9, 2.54] },
      { seen: looks('105@1-4 -95@4-8') },
      { seen: looks('150.9@7.57-10.45 129.5@11.25-15.35') },
      { seen: looks('-172@3.03-3.3'), walk: [1, 2.76] },
      { seen: looks('150@1-1.3') },
      // the first look too short for its turn, the second near the front or on the other side
      ...Array.from({ length: 18 }, (_, i): Scene => {
        const start = i % 3 ? 3.2 : 1;
        const end = round(start + 1.2 + 0.8 * rnd());
        const next = round(end + 0.4 * rnd());
        const seen: Look[] = [
          [Math.round(120 + 30 * rnd()), start, end],
          [pick(rnd, [0, -20, -40, -71]), next, round(next + 2)],
        ];
        return { seen, ...(i % 3 ? { walk: [1, 2.6] as [number, number] } : {}) };
      }),
      // one to four looks of 0.2 to 5 s, to any side, that overlap, touch or are apart
      ...Array.from({ length: 45 }, (_, i): Scene => {
        const [speed, length] = [0.6 + 0.6 * rnd(), 1 + 2 * rnd()];
        let at = i % 3 ? 0.4 + length / speed + pick(rnd, [-0.6, -0.2, 0, 0.2, 0.5, 1]) : 0.3 + rnd();
        const seen = Array.from({ length: 1 + Math.floor(4 * rnd()) }, (): Look => {
          const lasts = pick(rnd, [0.2, 0.6, 1.2, 1.2, 2.2, 3.5]) * (1 + 0.45 * rnd());
          const look: Look = [Math.round(360 * rnd() - 180), round(at), round(at + lasts)];
          at += lasts + pick(rnd, [-0.4 * Math.min(1, lasts), -0.2 * Math.min(1, lasts), 0, 0, 0.2, 0.4, 0.8, 1.8]);
          return look;
        });
        return { seen, height: round(1.5 + 0.5 * rnd()), ...(i % 3 ? { walk: [round(speed), round(length)] as [number, number] } : {}) };
      }),
    ];
    const wrong = scenes.flatMap((s) => {
      const plan = planOf(s);
      const rest = plan.walks[0]?.tArrive ?? 0;
      // (a look turns the body until 0.4 s before its end, from 0.6 s before the walk is over at the earliest)
      const turns = s.seen.map(([deg, start, end]) => ({ deg, from: Math.max(start, plan.walks.length ? rest - 0.6 : 0), until: end! - 0.4 })).filter((x) => x.until > x.from);
      // what counts at t: the last look that began; in a pause the next one, when it begins within 0.4 s, or within 1.2 s and the way home is not the
      // first part of the way to it; else the way home
      const counts = (t: number) => {
        const runs = turns.filter((x) => x.from <= t && t < x.until).at(-1);
        const last = turns
          .filter((x) => x.until <= t)
          .sort((x, y) => x.until - y.until)
          .at(-1);
        const next = turns.find((x) => x.from > t);
        if (runs || !last || !next) return runs;
        const pause = next.from - last.until - 0.4 - 1e-6;
        const [back, on] = [short(last.deg, 0), short(0, next.deg)];
        const homeFirst = Math.abs(short(last.deg, next.deg)) > 0.5 && (Math.min(Math.abs(back), Math.abs(on)) <= 0.5 || (back * on > 0 && Math.abs(back + on) <= 190));
        return pause <= 0.4 || (pause <= 1.2 && !homeFirst) ? next : undefined;
      };
      const found: string[] = [];
      for (let t = rest; t < after(s);) {
        const what = counts(t);
        const start = t;
        const turn = short(heading(plan, start), what?.deg ?? 0);
        const h: number[] = [];
        for (; t < after(s) && counts(t) === what; t += 2 * GRID_DT) h.push(heading(plan, t));
        // how far the body goes away again from where it has got to: 5° to come to rest, 8° at the end of a walk; and once it is under way
        const away = [turn, turn - 360 * Math.sign(turn)].slice(0, Math.abs(turn) > 168 ? 2 : 1).map((to) => {
          let [near, nearer, most, more] = [Infinity, Infinity, 0, 0];
          h.forEach((x, k) => {
            const off = Math.abs(x - h[0] - to);
            near = Math.min(near, off);
            most = Math.max(most, off - near);
            if (k * 2 * GRID_DT < 0.6) return;
            nearer = Math.min(nearer, off);
            more = Math.max(more, off - nearer);
          });
          return Math.max(most - (start - rest < 0.6 && s.walk ? 8 : 5.5), more - 1.5);
        });
        if (Math.min(...away) > 0) found.push(`${name(s)}: from ${start.toFixed(2)} s on ${Math.min(...away).toFixed(1)}° too far away from ${what ? `${what.deg}°` : 'home'}`);
        // the steps to something land while it lasts, or 0.4 s after it has let go
        for (const st of plan.stances) {
          if (st.reason !== 'turn-step' || st.hs < start + 0.4 || st.hs >= t) continue;
          const before = plan.stances.filter((x) => x.side === st.side && x.hs < st.hs).at(-1)!;
          const [was, is] = [before, st].map((x) => Math.abs(short(x.footprint.yaw / DEG, what?.deg ?? 0)));
          if (is > was + 5 && was < 165) found.push(`${name(s)}: a step at ${st.hs.toFixed(2)} s goes away from ${what ? `${what.deg}°` : 'home'} by ${(is - was).toFixed(0)}°`);
        }
      }
      return found;
    });
    expect(wrong).toEqual([]);
  });

  // regression: the feet set off for the way back as soon as it came into view, up to a second before the look let go of the body
  it('the body stays with a look until that lets go of it', () => {
    const rnd = prng(4110);
    const scenes: Scene[] = [
      ...[60, 65, 70, 110, 160].map((deg): Scene => ({ seen: [[deg, 1, 3]] })),
      ...Array.from({ length: 40 }, (): Scene => {
        const start = 0.3 + rnd();
        return { seen: [[Math.round(pick(rnd, [-1, 1]) * (40 + 135 * rnd())), round(start), round(start + 1 + 3.5 * rnd())]], clip: pick(rnd, ['stare', 'point']) };
      }),
    ];
    const left = scenes.flatMap((s) => {
      const [[deg, start, end]] = s.seen;
      // (it lets go of the body 0.4 s before its end)
      const h = headings(planOf(s), start, end! - 0.4).map((x) => x * Math.sign(deg));
      const back = Math.max(...h) - h[h.length - 1];
      return back <= 1 ? [] : [`${name(s)}: ${back.toFixed(1)}° back before it ends`];
    });
    expect(left).toEqual([]);
  });

  // regression: the body went round the longer way after a short look, and a head that kept to its shoulder looked away from what the body turned to
  it('from one look to one on the other side: the body goes the shorter way, and the face never looks away from what is looked at', () => {
    const rnd = prng(4111);
    const scenes: Scene[] = [
      { seen: looks('120@1-3.2 -70@3.2-6.2') },
      { seen: looks('90@1-2 -110@2-5') },
      { seen: looks('127@1-3.12 -66@3.12-5.8') },
      { seen: looks('-99@1-2.59 91@2.92-5.89') },
      ...Array.from({ length: 50 }, (): Scene => {
        const side = pick(rnd, [-1, 1]);
        const end = 1.8 + 1.8 * rnd();
        const next = end + pick(rnd, [0, 0, 0.2, 0.4]);
        const [a, b] = [80 + 95 * rnd(), 80 + 95 * rnd()];
        return {
          seen: [
            [Math.round(side * a), 1, round(end)],
            [Math.round(-side * b), round(next), round(next + 2 + 3 * rnd())],
          ],
        };
      }),
    ];
    const bad = scenes.flatMap((s) => {
      const plan = planOf(s);
      const [deg, start, end] = s.seen[1];
      const h = headings(plan, start, end! - 0.4);
      const turn = short(h[0], deg);
      const longer = Math.max(...h.map((x) => (h[0] - x) * Math.sign(turn)));
      // (up to 10° more than half a turn it goes on the way it is on)
      const out = Math.abs(turn) < 170 && longer > 20 ? [`${name(s)}: ${longer.toFixed(0)}° the longer way, ${Math.abs(turn).toFixed(0)}° is the shorter`] : [];
      const target = [2 * Math.sin(deg * DEG), 2 * Math.cos(deg * DEG)] as const;
      const over = gazeOver(plan, { start, end }, () => target);
      // (a head that turns 70° to a side is 110° off what lies straight behind it)
      const off = Math.max(...h.slice(12).map((x) => Math.abs(short(gazeTurn((deg - x) * DEG, over, 70 * DEG) / DEG, deg - x))));
      return [...out, ...(off <= 125 ? [] : [`${name(s)}: the face ${off.toFixed(0)}° off`])];
    });
    expect(bad).toEqual([]);
  });

  // regression: a turn too fast for the hips was made smaller, not slower, and stopped up to 24° short of a target within their reach
  it('a kneel or a crouch after a look that the hips made alone faces its target as far as the hips turn', () => {
    const rnd = prng(4107);
    const small: [down: string, look: number, start: number, target: number][] = [
      ['crouch-inspect', -18, 2.73, 40],
      ['crouch-inspect', 17, 2.43, -16],
      ['kneel', 19, 4.02, -55],
      ['kneel', 13, 3.98, -24],
      ['kneel', 15, 2.0, -20],
      ...Array.from({ length: 24 }, (): [string, number, number, number] => [rnd() < 0.5 ? 'kneel' : 'crouch-inspect', round(40 * rnd() - 20), round(1.8 + 2.5 * rnd()), round(120 * rnd() - 60)]),
    ];
    const gaps = [0.02, 0, 0.04, 0.19, 0, ...Array.from({ length: 24 }, () => round(0.8 * rnd()))];
    const to = (deg: number, y: number) => [1.5 * Math.sin(deg * DEG), y, 1.5 * Math.cos(deg * DEG)];
    const off = small.flatMap(([down, look, start, target], i) => {
      const actions = [
        { clip: 'stare', start: 0.5, end: round(start - gaps[i]), target: to(look, 1.3) },
        { clip: down, start, end: start + 3, target: to(target, 0.6) },
      ] as SyntheticOpts['actions'];
      const plan = synthetic({ height: 1.75, actions, horizon: start + 6 });
      const h = heading(plan, start + 1.6);
      const beyond = Math.abs(short(h, target)) - Math.max(0, Math.abs(target) - 20);
      return beyond <= 5 ? [] : [`${down} toward ${target}° at ${start} s, ${gaps[i]} s after a look at ${look}°: at ${h.toFixed(1)}°`];
    });
    expect(off).toEqual([]);
  });

  // regression: the feet made a pair of steps toward a look that was over before they were down, and the figure knelt up to 50° off its target
  it('a kneel or a crouch soon after a short look behind faces its target as far as the hips turn', () => {
    const rnd = prng(4108);
    const scenes = [
      { look: 150, lasts: 1.02, gap: 0.35, target: -27 },
      { look: -87, lasts: 1.05, gap: 0.11, target: 13 },
      ...Array.from({ length: 22 }, () => ({ look: round((60 + 110 * rnd()) * pick(rnd, [-1, 1])), lasts: round(0.8 + 0.4 * rnd()), gap: round(0.5 * rnd()), target: round(80 * rnd() - 40) })),
    ];
    const off = scenes.flatMap((s, i) => {
      const start = round(1 + s.lasts + s.gap);
      const to = (deg: number, y: number) => [1.5 * Math.sin(deg * DEG), y, 1.5 * Math.cos(deg * DEG)];
      const actions = [
        { clip: 'stare', start: 1, end: 1 + s.lasts, target: to(s.look, 1.3) },
        { clip: i % 2 ? 'kneel' : 'crouch-inspect', start, end: start + 3, target: to(s.target, 0.6) },
      ] as SyntheticOpts['actions'];
      const h = heading(synthetic({ height: 1.75, actions, horizon: start + 6 }), start + 1.6);
      return Math.abs(short(h, s.target)) <= Math.max(0, Math.abs(s.target) - 20) + 12 ? [] : [`${JSON.stringify(s)}: at ${h.toFixed(1)}°`];
    });
    expect(off).toEqual([]);
  });

  // regression: hips on held feet had to be at rest again by the end of the pose, and set off for it up to 0.7 s before the pose let go of them
  it('a kneel or a crouch stays with its target until it lets go of the body', () => {
    const left = ['kneel', 'crouch-inspect'].flatMap((clip) =>
      [40, 70, 100, 130].flatMap((look) =>
        [
          { lasts: 1.5, gap: 0, side: 0, holds: 2.6 },
          { lasts: 1.5, gap: 0.4, side: 20, holds: 2.6 },
          { lasts: 2.5, gap: 0, side: -30, holds: 4 },
          { lasts: 3.5, gap: 0.8, side: 50, holds: 2.6 },
        ].flatMap(({ lasts, gap, side, holds }) => {
          const start = 1 + lasts + gap;
          const to = (deg: number, y: number) => [1.5 * Math.sin(deg * DEG), y, 1.5 * Math.cos(deg * DEG)];
          const actions = [
            { clip: 'stare', start: 1, end: 1 + lasts, target: to(look, 1.3) },
            { clip, start, end: start + holds, target: to(look - side, 0.6) },
          ] as SyntheticOpts['actions'];
          const off = headings(synthetic({ height: 1.75, actions, horizon: start + holds + 3 }), start, start + holds - 0.4).map((x) => Math.abs(short(x, look - side)));
          const back = off[off.length - 1] - Math.min(...off);
          return back <= 1.5 ? [] : [`${clip} at ${look - side}° for ${holds} s, ${gap} s after a look at ${look}° for ${lasts} s: ${back.toFixed(0)}° away again before it lets go`];
        }),
      ),
    );
    expect(left).toEqual([]);
  });

  // regression: the foot under the knee pointed to what the character knelt to, and the hips could not turn from there to what the hands did on the
  // other side: the kneel was refused (hip-twist 37°, limit 35°)
  it('a kneel stands so that the hips reach what the hands do in it, on either side', () => {
    const to = (deg: number, y: number) => [round(0.7 * Math.sin(deg * DEG)), y, round(0.7 * Math.cos(deg * DEG))];
    const rnd = prng(4121);
    const scenes = [
      [
        { clip: 'kneel', start: 1, end: 5, target: [-0.35, 0.5, 0.606] },
        { clip: 'point', start: 1.7, end: 4.6, target: [0.35, 1, 0.606] },
      ],
      ...Array.from({ length: 48 }, (_, i) => {
        const side = i % 2 ? 1 : -1;
        const [a, b] = [side * (20 + 25 * rnd()), -side * (20 + 30 * rnd())];
        const start = round(1 + 0.2 + 1.3 * rnd());
        const clip = pick(rnd, ['press', 'point', 'reach']);
        // the kneel is toward one thing and the hands work at another, or it has no target and they do one thing after the other
        return i % 3
          ? [
              { clip: 'kneel', start: 1, end: 5, target: to(a, 0.5) },
              { clip, start, end: 4.6, target: to(b, 0.6) },
            ]
          : [
              { clip: 'kneel', start: 1, end: 7 },
              { clip, start, end: round(start + 2), target: to(a, 0.6) },
              { clip, start: round(start + 2 + 0.6 * rnd()), end: 6.6, target: to(b, 0.6) },
            ];
      }),
    ];
    const refused = scenes.flatMap((actions) => {
      const plan = synthetic({ height: 1.75, actions: actions as unknown as SyntheticOpts['actions'], horizon: 11 });
      const issues = plan.issues.filter((x) => !['turn-slow', 'no-balance'].includes(x.code));
      return issues.length || !plan.stances.some((x) => x.kind === 'kneel') ? [`${JSON.stringify(actions)}: ${issues.map((x) => x.detail).join('; ') || 'no kneel'}`] : [];
    });
    expect(refused).toEqual([]);
  });

  // regression: the hips went over from one target to the next at once, and the arm that came back passed through the trunk (Blender)
  it('in a kneel or a crouch the hips come back between two things that the hands do', () => {
    for (const down of ['kneel', 'crouch-inspect']) {
      const actions = [
        { clip: down, start: 0.2, end: 6.2 },
        { clip: 'press', start: 1.2, end: 2.6, target: [-0.1, 0.65, 0.6] },
        { clip: 'reach', start: 2.8, end: 4.2, target: [0.25, 0.7, 0.5] },
        { clip: 'press', start: 4.4, end: 5.8, target: [-0.55, 0.8, 0.2] },
      ] as unknown as SyntheticOpts['actions'];
      const plan = synthetic({ height: 1.75, actions, horizon: 9 });
      expect(headings(plan, 3.5, 3.7)[0], down).toBeGreaterThan(5);
      for (const t of [2.7, 4.3]) expect(Math.abs(heading(plan, t)), `${down} at ${t} s`).toBeLessThan(1);
      expect(heading(plan, 5.2), down).toBeLessThan(-15);
    }
  });

  it('a turn takes no more steps than it needs: no two small pairs in a row', () => {
    const scenes: Scene[] = [
      { seen: looks('-110@2.85-4.35 75@4.95-7.45'), walk: [1, 2] },
      { seen: looks('-60@2.85-4.35 110@4.65-7.15'), walk: [1, 2] },
      ...family(4105, 16, () => 2, false).map((s, i): Scene => ({
        ...s,
        walk: i % 2 ? [1, 2] : undefined,
        seen: s.seen.map(([d, a, b]) => [d, round(a + 2 * (i % 2)), round(b! + 2 * (i % 2))] as Look),
      })),
    ];
    const bad = scenes.flatMap((s) => {
      const plan = planOf(s);
      const runs = (['L', 'R'] as const).map((side) => {
        const prints = plan.stances.filter((x) => x.side === side);
        let [run, most] = [0, 0];
        prints.forEach((x, i) => {
          const turn = i ? Math.abs(short(prints[i - 1].footprint.yaw / DEG, x.footprint.yaw / DEG)) : 0;
          run = x.reason === 'turn-step' && turn < 15 ? run + 1 : 0;
          most = Math.max(most, run);
        });
        return most;
      });
      return Math.max(...runs) < 2 ? [] : [`${name(s)}: ${Math.max(...runs)}`];
    });
    expect(bad).toEqual([]);
  });
});
