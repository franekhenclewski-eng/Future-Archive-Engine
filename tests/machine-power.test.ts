import { describe, expect, it } from 'vitest';
import { GB } from '../scripts/lib/machine-load.mjs';
import { decide, feel, PRIORITIES, workersFor } from '../scripts/lib/machine-power.mjs';
import type { Look, Priority, Row, Task } from '../scripts/lib/machine-power.mjs';

const NOW = 1_800_000_000_000;
const ago = (seconds: number) => NOW - seconds * 1000;
let count = 0;
/** A task that has run for a minute, wants nothing and is looked after. */
const task = (o: Partial<Task> = {}): Task => ({
  v: 1,
  id: (++count).toString(16).padStart(8, '0'),
  kind: 'run',
  name: o.priority ?? 'normal',
  priority: 'normal',
  as: null,
  state: 'running',
  holder: [100, 1],
  since: ago(60),
  beat: NOW,
  started: o.state === 'waiting' ? null : ago(60),
  asked: null,
  used: 0,
  pausable: false,
  gets: 0,
  misses: 0,
  wants: 0,
  short: null,
  held: null,
  freed: null,
  calm: null,
  sessions: [],
  groups: [],
  note: null,
  ...o,
});
const waiting = (o: Partial<Task> = {}) => task({ state: 'waiting', calm: ago(2), ...o });
const hungry = (o: Partial<Task> = {}) => task({ priority: 'critical', name: 'walk', gets: 2, misses: 1.5, wants: 3.5, short: ago(20), ...o });
const machine = (o: { cpu?: number | null; free?: number | null; pressure?: Look['memory']['pressure']; disk?: Look['disk']; load?: number; cores?: number } = {}): Look => ({
  cores: o.cores ?? 4,
  cpu: o.cpu === undefined ? 0.2 : o.cpu,
  load: [o.load ?? 9, 9, 9],
  memory: { total: 16 * GB, available: o.free === null ? null : (o.free ?? 10) * GB, swapUsed: 0, pressure: o.pressure ?? null },
  disk: o.disk === undefined ? { used: 50 * GB, free: 50 * GB } : o.disk,
});
const plan = (tasks: Task[], reading = machine()) => {
  const rows = decide({ tasks, reading, now: NOW });
  return tasks.map((t) => rows.get(t.id)!);
};
const does = (tasks: Task[], reading = machine()) => plan(tasks, reading).map((r) => r.does);

/** A small generator with a seed (mulberry32), so that a failure can be repeated. */
const random = (seed: number) => {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
};

describe('machine power: what a task gets and misses', () => {
  it('misses what it waits for, but never more than the rest of the machine', () => {
    const none = { gets: 0, misses: 0, short: null };
    // eight threads on four cores wait for each other: nothing is kept from them
    expect(feel(none, { ran: 4, waited: 4 }, 4, NOW)).toMatchObject({ gets: 2, misses: 0, short: null });
    expect(feel(none, { ran: 2, waited: 3 }, 4, NOW)).toMatchObject({ gets: 1, misses: 1, wants: 2, short: NOW });
  });

  it('is short from a quarter on, and until it is under a tenth', () => {
    const at = (misses: number, short: number | null) => feel({ gets: 1 - misses, misses, short }, { ran: 4 * (1 - misses), waited: 4 * misses }, 4, NOW).short;
    expect([at(0.3, null), at(0.15, null), at(0.15, 5), at(0.05, 5)]).toEqual([NOW, null, 5, null]);
    // a task that wants next to nothing is not worth a hold
    expect(feel({ gets: 0.05, misses: 0.1, short: null }, { ran: 0.05, waited: 0.1 }, 4, NOW).short).toBeNull();
  });

  it('gets workers by its priority, the cores and the memory', () => {
    const of = (cores: number, free: number | null, asked: number | null = null) =>
      [...PRIORITIES].reverse().map((priority) => workersFor({ priority, cores, free: free === null ? null : free * GB, asked: asked === null ? null : asked * GB }));
    expect(of(4, 12)).toEqual([4, 3, 2, 1]);
    expect(of(10, 12)).toEqual([10, 8, 5, 3]);
    expect(of(10, 4)).toEqual([2, 2, 2, 2]);
    expect(of(10, 12, 3)).toEqual([3, 3, 3, 3]);
    expect([of(8, null), of(8, 0)]).toEqual([
      [8, 6, 4, 2],
      [1, 1, 1, 1],
    ]);
  });
});

describe('machine power: whose turn it is', () => {
  it('starts at the second look with room, a critical task at the first', () => {
    expect(plan([waiting({ calm: null })])[0]).toMatchObject({ does: 'wait', calm: NOW });
    expect(does([waiting()])).toEqual(['start']);
    expect(does([waiting({ priority: 'critical', calm: null })])).toEqual(['start']);
  });

  it('lets a more important waiting task go first, and two equal ones do not wait for each other', () => {
    expect(does([waiting({ priority: 'high' }), waiting()])).toEqual(['start', 'wait']);
    const [a, b] = [waiting({ since: ago(9) }), waiting({ since: ago(8) })];
    // the second one waits for one look only, since the first one can start; then the first one has just started
    expect(does([a, b])).toEqual(['start', 'wait']);
    expect(does([{ ...a, state: 'running', started: ago(6) }, b])).toEqual(['run', 'start']);
    // an equal task that cannot start itself keeps nobody waiting
    expect(does([{ ...a, asked: 12 * GB, calm: null }, b])).toEqual(['wait', 'start']);
  });

  it('does not count a waiting task whose `run` was stopped; that one waits for nobody else either', () => {
    expect(does([waiting({ priority: 'critical', beat: ago(16) }), waiting()])[1]).toBe('start');
    expect(does([waiting({ priority: 'critical', beat: ago(14) }), waiting()])[1]).toBe('wait');
  });

  it('counts the memory that running tasks asked for and have not used yet', () => {
    const other = (used: number, state: Task['state'] = 'running') => task({ asked: 6 * GB, used: used * GB, state, beat: ago(99) });
    const mine = waiting({ asked: 4 * GB });
    // 10 GB free, 1.5 GB always stay
    expect([other(3), other(1), other(1, 'held'), other(1, 'waiting')].map((t) => does([t, mine])[1])).toEqual(['start', 'wait', 'wait', 'start']);
    expect(plan([other(1), mine])[1]!.why).toBe('asks for 4 GB, 5 GB of memory is free');
  });

  it('without --memory needs the room of a heavy job, a critical task only the last reserve', () => {
    const at = (o: Partial<Task>, free: number) => does([waiting(o)], machine({ free }))[0];
    expect([at({}, 5), at({}, 4.9), at({ priority: 'critical' }, 1.5), at({ priority: 'critical' }, 1.4)]).toEqual(['start', 'wait', 'start', 'wait']);
  });

  it('keeps a critical task waiting for memory and disk only', () => {
    const at = (reading: Look) => does([waiting({ priority: 'critical' }), waiting()], reading);
    expect(at(machine({ cpu: 1 }))).toEqual(['start', 'wait']);
    expect(does([waiting()], machine({ cpu: 1 }))).toEqual(['wait']);
    expect(at(machine({ disk: { used: 96 * GB, free: 4 * GB } }))[0]).toBe('start');
    expect(does([waiting()], machine({ disk: { used: 96 * GB, free: 4 * GB } }))).toEqual(['wait']);
    expect(at(machine({ disk: { used: 98 * GB, free: 1 * GB } }))[0]).toBe('wait');
  });

  it('starts nothing below a task that misses much, and nothing equal beside one that has just started', () => {
    expect(does([hungry({ short: NOW }), waiting({ priority: 'high' }), waiting({ priority: 'critical', since: ago(1) })])).toEqual(['run', 'wait', 'start']);
    expect(plan([hungry(), waiting()])[1]!.why).toBe('"walk" (critical) misses 1.5 cores');
    const fresh = (priority: Priority) => does([task({ priority, started: ago(4) }), waiting()])[1];
    expect((['low', 'normal', 'high'] as const).map(fresh)).toEqual(['start', 'wait', 'wait']);
  });

  it('does not count what less important tasks take of the processor, nor the load of the last minute', () => {
    const low = task({ priority: 'low', gets: 3.5 });
    expect(does([low, waiting()], machine({ cpu: 1, load: 20 }))[1]).toBe('start');
    expect(does([{ ...low, priority: 'normal' }, waiting()], machine({ cpu: 1 }))[1]).toBe('wait');
    expect(does([waiting()], machine({ cpu: null }))).toEqual(['wait']);
  });

  it('of two that start together in any order of their steps, never gives both the same room', () => {
    // each: look, write the claim, look again, start or withdraw; every order of the 2 x 3 steps
    const orders = (a: number, b: number): string[] => (a + b === 0 ? [''] : [...(a ? orders(a - 1, b).map((s) => `a${s}`) : []), ...(b ? orders(a, b - 1).map((s) => `b${s}`) : [])]);
    let started = 0;
    for (const [pa, pb] of PRIORITIES.flatMap((p) => PRIORITIES.map((q) => [p, q] as const)))
      for (const order of orders(3, 3)) {
        // the files, as each of them is written at the start
        const files = { a: waiting({ priority: pa, asked: 6 * GB, calm: ago(2) }), b: waiting({ priority: pb, asked: 6 * GB, calm: ago(2) }) };
        const step = { a: 0, b: 0 };
        const goes = (x: 'a' | 'b') => decide({ tasks: [files.a, files.b], reading: machine(), now: NOW }).get(files[x].id)!.does === 'start';
        for (const x of [...order] as ('a' | 'b')[]) {
          const s = step[x]++;
          if (s === 0) step[x] = goes(x) ? 1 : 9;
          else if (s === 1) files[x] = { ...files[x], state: 'starting' };
          else if (s === 2) files[x] = { ...files[x], state: goes(x) ? 'running' : 'waiting' };
        }
        const up = [files.a, files.b].filter((t) => t.state === 'running');
        expect(up.length, `${pa} ${pb} ${order}`).toBeLessThanOrEqual(1);
        started += up.length;
        // both withdrew: at the next look one of them starts
        if (!up.length) expect([goes('a'), goes('b')].filter(Boolean), `${pa} ${pb} ${order}`).toHaveLength(1);
      }
    expect(started).toBeGreaterThan(100);
  });
});

describe('machine power: holding and letting go', () => {
  const low = (o: Partial<Task> = {}) => task({ priority: 'low', pausable: true, gets: 1, wants: 3, ...o });
  const held = (o: Partial<Task> = {}) => low({ state: 'held', held: ago(60), gets: 0, ...o });

  it('holds only what was started with --pausable, takes something, and stands below a task that has missed much for a while', () => {
    const at = (t: Task, h = hungry()) => does([h, t])[1];
    expect(at(low())).toBe('hold');
    const never = [low({ pausable: false }), low({ gets: 0.05 }), low({ kind: 'rule' }), low({ priority: 'critical' }), low({ as: 'critical' }), low({ freed: ago(29) })];
    expect(never.map((t) => at(t))).toEqual(never.map(() => 'run'));
    expect([hungry({ short: ago(9) }), hungry({ short: null }), hungry({ beat: ago(16) }), hungry({ state: 'held' })].map((h) => at(low(), h))).toEqual(['run', 'run', 'run', 'run']);
  });

  it('goes step by step, the least important and the latest first', () => {
    const [a, b, c] = [low({ priority: 'normal' }), low({ since: ago(50) }), low({ since: ago(40) })];
    expect(does([hungry(), a, b, c])).toEqual(['run', 'run', 'run', 'hold']);
    expect(does([hungry(), a, b, held({ since: ago(40), held: ago(9) })])).toEqual(['run', 'run', 'run', 'hold']);
    expect(does([hungry(), a, b, held({ since: ago(40), held: ago(11) })])).toEqual(['run', 'run', 'hold', 'hold']);
    // the least important one may not be held again yet: then the one above it is not held in its place
    expect(does([hungry(), a, { ...b, freed: ago(20) }])).toEqual(['run', 'run', 'run']);
  });

  it('lets go again when there has been room for a while, the most important first, one after the other', () => {
    const idle = task({ priority: 'critical', name: 'walk' });
    const at = (t: Task, cpu = 0.2) => plan([idle, t], machine({ cpu }))[1]!;
    expect(at(held())).toMatchObject({ does: 'hold', calm: NOW });
    expect(at(held({ calm: ago(9) }))).toMatchObject({ does: 'hold', calm: ago(9) });
    expect(at(held({ calm: ago(11) })).does).toBe('run');
    // it wants 3 cores and 0.8 are idle
    expect(at(held({ calm: ago(11) }), 0.8)).toMatchObject({ does: 'hold', calm: null, why: '"walk" (critical) uses the processor' });
    const [a, b] = [held({ priority: 'normal', calm: ago(20) }), held({ calm: ago(20) })];
    expect(does([idle, a, b])).toEqual(['run', 'run', 'hold']);
    expect(does([idle, { ...a, state: 'running', held: null, freed: ago(9) }, b])).toEqual(['run', 'run', 'hold']);
    expect(does([idle, { ...a, state: 'running', held: null, freed: ago(11) }, b])).toEqual(['run', 'run', 'run']);
  });

  it('lets go at once when nothing more important runs, its priority was raised, or a more important task waits for its lock', () => {
    expect(does([held()], machine({ cpu: 1 }))).toEqual(['run']);
    expect(does([hungry(), held({ priority: 'critical' })])[1]).toBe('run');
    expect(does([hungry(), held({ as: 'critical' })])[1]).toBe('run');
  });

  it('holds nothing for longer than the longest hold; one more important that is held goes on with it', () => {
    expect([299, 301].map((s) => does([hungry(), held({ held: ago(s) })])[1])).toEqual(['hold', 'run']);
    expect(does([hungry(), held({ priority: 'normal', held: ago(100) }), held({ held: ago(301) })])).toEqual(['run', 'run', 'run']);
    // the clock was set back: a time that lies far ahead is no reason to wait for it
    expect(does([hungry(), held({ held: NOW + 9e6 })])[1]).toBe('run');
  });

  it('when memory runs out holds the least important, never the last one that runs, and lets go only with a margin', () => {
    const [a, b] = [low({ gets: 0, since: ago(50) }), low({ gets: 0, since: ago(40) })];
    expect(does([a, b], machine({ free: 1.4 }))).toEqual(['run', 'hold']);
    expect(does([a, b], machine({ free: 1.6 }))).toEqual(['run', 'run']);
    expect(does([a, b], machine({ pressure: 'critical' }))).toEqual(['run', 'hold']);
    expect(does([a], machine({ free: 1.4 }))).toEqual(['run']);
    expect([2.9, 3.1].map((free) => does([a, held({ calm: ago(11) })], machine({ free }))[1])).toEqual(['hold', 'run']);
  });

  it('gives shares by priority, and the share of whoever waits for its lock', () => {
    expect(plan(PRIORITIES.map((priority) => task({ priority }))).map((r) => [r.nice, r.oom])).toEqual([
      [19, 500],
      [13, 250],
      [7, 100],
      [0, 0],
    ]);
    expect(plan([low({ as: 'critical' })])[0]).toMatchObject({ nice: 0, oom: 0, why: 'a critical task waits for a lock that it has' });
  });

  it('in 4000 random situations never gives a more important task less than a less important one that wants the same', () => {
    const r = random(20261227);
    const place = { start: 1, wait: 0, run: 1, hold: 0 };
    for (let i = 0; i < 4000; i++) {
      const time = (max: number) => (r.next() < 0.3 ? null : ago(r.below(max)));
      const tasks = Array.from({ length: 2 + r.below(5) }, () => {
        const state = r.pick(['waiting', 'starting', 'running', 'running', 'held'] as const);
        const [gets, misses] = state === 'running' ? [r.next() * 3, r.next() * 2] : [0, 0];
        return task({
          priority: r.pick(PRIORITIES),
          as: r.next() < 0.1 ? 'critical' : null,
          state,
          since: ago(r.below(900)),
          started: state === 'waiting' ? null : ago(r.below(900)),
          beat: ago(r.next() < 0.1 ? 20 : 1),
          asked: r.next() < 0.5 ? null : r.below(6) * GB,
          used: r.next() * 3 * GB,
          pausable: state === 'held' || r.next() < 0.6,
          gets,
          misses,
          wants: gets + misses || r.next() * 4,
          short: state === 'running' ? time(30) : null,
          held: state === 'held' ? ago(r.below(320)) : null,
          freed: state === 'running' ? time(60) : null,
          calm: state === 'waiting' || state === 'held' ? time(20) : null,
        });
      });
      const reading = machine({ cpu: r.next(), free: r.next() * 12, cores: r.pick([4, 10]) });
      const rows = plan(tasks, reading);
      const rank = (t: Task) => Math.max(PRIORITIES.indexOf(t.priority), PRIORITIES.indexOf(t.as as Priority));
      const same = (a: Task, b: Task) => a.beat === b.beat && (a.state === 'waiting') === (b.state === 'waiting') && a.state !== 'starting' && b.state !== 'starting' && a.pausable === b.pausable;
      tasks.forEach((a, m) =>
        tasks.forEach((b, n) => {
          if (rank(a) <= rank(b)) return;
          expect(rows[m]!.nice, `${i}`).toBeLessThan(rows[n]!.nice);
          expect(rows[m]!.oom, `${i}`).toBeLessThan(rows[n]!.oom);
          // the same wishes and the same past: then what happens to them is no worse for the more important one
          const twin = { ...b, id: a.id, priority: a.priority, as: a.as, name: a.name };
          if (!same(a, b)) return;
          const both = tasks.map((t) => (t === a ? twin : t));
          const [x, y] = [decide({ tasks: both, reading, now: NOW }).get(a.id)!, decide({ tasks: both, reading, now: NOW }).get(b.id)!];
          expect(place[x.does], `${i}: ${x.does} ${y.does}`).toBeGreaterThanOrEqual(place[y.does]);
        }),
      );
      rows.forEach((row: Row, n) => {
        const t = tasks[n]!;
        if (row.does === 'hold') expect(t.pausable && t.kind === 'run' && ['running', 'held'].includes(t.state)).toBe(true);
        if (t.state === 'held' && t.held! < ago(300)) expect(row.does).toBe('run');
        expect(row.does === 'start' || row.does === 'wait').toBe(t.state === 'waiting' || t.state === 'starting');
      });
    }
  });
});
