import { describe, expect, it } from 'vitest';
import { GB } from '../scripts/lib/machine-load.mjs';
import { decide, feel, GIVES, PRIORITIES, workersFor } from '../scripts/lib/machine-power.mjs';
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
  back: null,
  before: [],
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
const plan = (tasks: Task[], reading = machine(), background = false) => {
  const rows = decide({ tasks, reading, now: NOW, background });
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
    expect(plan([other(1), mine])[1]!.why).toBe('asks for 4 GB, 5 GB of memory is free beside what "normal" (normal) asked for, and 1.5 GB have to stay free');
    expect(plan([other(6), mine], machine({ free: 3 }))[1]!.why).toBe('asks for 4 GB, 3 GB of memory is free, and 1.5 GB have to stay free');
    // a Mac or a Linux that says so itself, however much is free
    const critical = plan([task({ priority: 'high' }), task({ priority: 'low', pausable: true }), waiting()], machine({ pressure: 'critical' }));
    expect(critical.map((r) => [r.does, r.why])).toEqual([['run', 'gives way to what is more important'], ['hold', 'memory pressure: critical'], ['wait', 'memory pressure: critical']]); // prettier-ignore
  });

  it('without --memory needs only the last reserve, but beside an equal task of unknown size the room of a heavy job', () => {
    const at = (o: Partial<Task>, free: number, ...others: Task[]) => does([waiting(o), ...others], machine({ free }))[0];
    expect([at({}, 1.5), at({}, 1.4), at({ priority: 'critical' }, 1.5), at({ priority: 'critical' }, 1.4)]).toEqual(['start', 'wait', 'start', 'wait']);
    for (const other of [task(), task({ state: 'held', held: ago(9) }), task({ beat: ago(99) })]) expect([at({}, 5, other), at({}, 4.9, other)], other.state).toEqual(['start', 'wait']);
    // what the others need is known, or they have nothing yet
    for (const other of [task({ asked: 1 * GB, used: 1 * GB }), task({ kind: 'rule', used: 2 * GB }), waiting({ since: ago(1) })]) expect(at({}, 1.5, other)).toBe('start');
    expect(at({ asked: GB }, 2.5, task())).toBe('start');
    // who does not say what it needs hears who is in the way, and what helps
    expect(plan([waiting(), task({ name: 'server' })], machine({ free: 3 }))[0]).toMatchObject({
      why: '3 GB of memory is free, and "server" (normal) did not say what it needs: one after the other, unless one of them says --memory',
    });
    expect(plan([waiting(), task({ name: 'server' })], machine({ free: 1 }))[0]!.why).toBe('1 GB of memory is free, and 1.5 GB have to stay free');
  });

  it('is never kept from starting by a less important task of unknown size, but for the few seconds until that one shows what it takes', () => {
    const at = (priority: Priority, other: Partial<Task>) => plan([waiting({ priority }), task({ name: 'server', ...other })], machine({ free: 3 }))[0]!;
    for (const x of PRIORITIES)
      for (const y of PRIORITIES)
        for (const o of [{}, { beat: ago(99) }, { state: 'held', held: ago(9), pausable: true } as const])
          expect(at(x, { priority: y, ...o }).does, `${x} beside ${y}, ${o.state ?? 'running'}`).toBe(PRIORITIES.indexOf(x) > PRIORITIES.indexOf(y) ? 'start' : 'wait');
    for (const fresh of [{ started: ago(4) }, { state: 'starting' } as const]) {
      expect(at('high', { priority: 'low', ...fresh })).toMatchObject({ does: 'wait', why: '"server" has just started' });
      expect(at('critical', { priority: 'low', ...fresh }).does).toBe('start');
    }
  });

  it('keeps a critical task waiting for memory, disk and a critical one that has just started only', () => {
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
    // nor two critical ones with the same free memory: nobody sees yet what the first one takes of it
    const second = (o: Partial<Task>) => does([task({ priority: 'critical', ...o }), waiting({ priority: 'critical' })])[1];
    expect([second({ started: ago(4) }), second({ started: ago(6) }), second({ started: ago(4), priority: 'high' })]).toEqual(['wait', 'start', 'start']);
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
    // its `run` was stopped and cannot let it go: the next one does not wait for that
    expect(does([idle, { ...a, beat: ago(16) }, b])[2]).toBe('run');
  });

  it('lets go at once when nothing more important runs, its priority was raised, or a more important task waits for its lock', () => {
    expect(does([held()], machine({ cpu: 1 }))).toEqual(['run']);
    expect(does([hungry(), held({ priority: 'critical' })])[1]).toBe('run');
    expect(does([hungry(), held({ as: 'critical' })])[1]).toBe('run');
  });

  it('holds nothing for longer than the longest hold; one more important that is held goes on with it', () => {
    expect([299, 301].map((s) => does([hungry(), held({ held: ago(s) })])[1])).toEqual(['hold', 'run']);
    expect(does([hungry(), held({ priority: 'normal', held: ago(100) }), held({ held: ago(301) })])).toEqual(['run', 'run', 'run']);
    // but not with one whose own `run` was stopped: it stays there, and everybody else would go on at every look
    expect(does([hungry(), held({ priority: 'normal', held: ago(100) }), held({ held: ago(301), beat: ago(16) })])[1]).toBe('hold');
    // the clock was set back: a time that lies far ahead is no reason to wait for it
    expect(does([hungry(), held({ held: NOW + 9e6 })])[1]).toBe('run');
  });

  it('when memory runs out holds the least important, never the last one that runs, and lets go only with a margin', () => {
    const [a, b] = [low({ gets: 0, since: ago(50) }), low({ gets: 0, since: ago(40) })];
    expect(does([a, b], machine({ free: 1.4 }))).toEqual(['run', 'hold']);
    expect(does([a, b], machine({ free: 1.6 }))).toEqual(['run', 'run']);
    expect(does([a, b], machine({ pressure: 'critical' }))).toEqual(['run', 'hold']);
    expect(does([a], machine({ free: 1.4 }))).toEqual(['run']);
    const later = held({ calm: ago(11) });
    expect([2.9, 3.1].map((free) => does([a, later], machine({ free }))[1])).toEqual(['hold', 'run']);
    // the system says it itself, whatever is free: to let it go now would only mean to hold it again
    expect(plan([a, later], machine({ pressure: 'critical' }))[1]).toMatchObject({ does: 'hold', why: 'memory pressure: critical' });
    expect(does([a, later], machine({ pressure: 'warn' }))[1]).toBe('run');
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

  it('where a share is taken for good puts nobody below a less important rule, whose programs keep theirs', () => {
    const at = (forGood: boolean, ...tasks: Task[]) => [...decide({ tasks, reading: machine(), now: NOW, forGood }).values()].map((r) => r.nice);
    const rule = (priority: Priority, o: Partial<Task> = {}) => task({ kind: 'rule', priority, ...o });
    const all = PRIORITIES.map((priority) => task({ priority })).reverse();
    // the plan has the most important one first
    expect(at(true, ...all, rule('normal', { since: ago(1) }))).toEqual([0, 0, 13, 0, 19]);
    expect(at(true, ...all, rule('low', { since: ago(1) }))).toEqual([0, 0, 0, 19, 0]);
    // also one whose `manage` was stopped: its programs run on
    expect(at(true, ...all, rule('low', { since: ago(1), beat: ago(99) }))).toEqual([0, 0, 0, 19, 0]);
    expect(at(true, ...all, rule('critical', { since: ago(1) }))).toEqual([0, 0, 7, 13, 19]);
    expect(at(true, ...all)).toEqual([0, 7, 13, 19]);
    expect(at(false, ...all, rule('low', { since: ago(1) }))).toEqual([0, 7, 13, 19, 19]);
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
          kind: state === 'running' && r.next() < 0.2 ? 'rule' : 'run',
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
      // where nobody can give a share back: nobody has less there, and no less important one has more
      const good = decide({ tasks, reading, now: NOW, forGood: true });
      // only macOS has the background
      expect(rows.some((row) => row.back)).toBe(false);
      const rank = (t: Task) => Math.max(PRIORITIES.indexOf(t.priority), PRIORITIES.indexOf(t.as as Priority));
      const same = (a: Task, b: Task) =>
        a.beat === b.beat && (a.state === 'waiting') === (b.state === 'waiting') && a.state !== 'starting' && b.state !== 'starting' && a.pausable === b.pausable && a.kind === b.kind;
      tasks.forEach((a, m) =>
        tasks.forEach((b, n) => {
          if (rank(a) <= rank(b)) return;
          expect(rows[m]!.nice, `${i}`).toBeLessThan(rows[n]!.nice);
          expect(rows[m]!.oom, `${i}`).toBeLessThan(rows[n]!.oom);
          expect(good.get(a.id)!.nice, `${i}`).toBeLessThanOrEqual(good.get(b.id)!.nice);
          expect(good.get(a.id)!.oom, `${i}`).toBe(rows[m]!.oom);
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

describe('machine power: the background of macOS', () => {
  const low = (o: Partial<Task> = {}) => task({ priority: 'low', gets: 1, wants: 3, ...o });
  const behind = (o: Partial<Task> = {}) => low({ back: ago(60), ...o });
  const at = (tasks: Task[], cpu = 0.2) => plan(tasks, machine({ cpu }), true);
  const backs = (tasks: Task[], cpu?: number) => at(tasks, cpu).map((r) => r.back);

  it('is only for what stands below a task that has missed much for some seconds, and takes something itself', () => {
    expect(at([hungry(), low()])).toMatchObject([
      { back: false, why: 'keeps its full share' },
      { back: true, does: 'run', why: 'goes into the background: "walk" (critical) misses 1.5 cores' },
    ]);
    const never = [low({ gets: 0.05 }), low({ kind: 'rule' }), low({ priority: 'critical' }), low({ as: 'critical' }), waiting({ priority: 'low' })];
    expect(never.map((t) => backs([hungry(), t])[1])).toEqual(never.map(() => false));
    expect([hungry({ short: ago(4) }), hungry({ short: null }), hungry({ beat: ago(16) }), hungry({ state: 'held' })].map((h) => backs([h, low()])[1])).toEqual([false, false, false, false]);
    // nowhere else is there one
    expect(plan([hungry(), low()])[1]).toMatchObject({ back: false, why: 'gives way to what is more important' });
  });

  it('takes the least important first, and the next one when the effect can be seen', () => {
    const [high, normal, a, b] = [low({ priority: 'high' }), low({ priority: 'normal' }), low({ since: ago(50) }), low({ since: ago(40) })];
    expect(backs([hungry(), high, normal, a, b])).toEqual([false, false, false, false, true]);
    expect(backs([hungry(), high, normal, a, { ...b, back: ago(4) }])).toEqual([false, false, false, false, true]);
    expect(backs([hungry(), high, normal, a, { ...b, back: ago(6) }])).toEqual([false, false, false, true, true]);
    // what begins below one that is there goes there too
    expect(at([hungry(), high, { ...normal, back: ago(1) }, a])).toMatchObject([
      { back: false },
      { back: false },
      { back: true },
      { back: true, why: 'goes into the background: "normal" (normal) is there' },
    ]);
  });

  it('gives it back at once when nothing more important runs, the task is as important, or that one waits for its lock', () => {
    expect(at([behind()], 1)).toMatchObject([{ back: false, why: 'comes out of the background' }]);
    expect([behind({ priority: 'critical' }), behind({ as: 'critical' })].map((t) => backs([hungry(), t], 1)[1])).toEqual([false, false]);
    expect(backs([hungry({ beat: ago(16) }), behind()], 1)[1]).toBe(false);
  });

  it('gives it back otherwise when there has been room for ten seconds, the most important first', () => {
    const walk = task({ priority: 'critical', name: 'walk' });
    const one = (o: Partial<Task>, cpu = 0.2, h = walk) => at([h, behind(o)], cpu)[1]!;
    expect(one({})).toMatchObject({ back: true, calm: NOW, why: 'in the background: there is room, it comes back in a moment' });
    expect([one({ calm: ago(9) }), one({ calm: ago(11) })].map((r) => r.back)).toEqual([true, false]);
    expect(one({ calm: ago(11) }, 0.2, hungry())).toMatchObject({ back: true, calm: null, why: 'in the background: "walk" (critical) misses 1.5 cores' });
    // it wants 3 cores: half of that is there with what it gets itself, or not
    expect(one({ calm: ago(11) }, 0.9).why).toBe('in the background: "walk" (critical) uses the processor');
    expect(one({ calm: ago(11) }, 0.85).back).toBe(false);
    const [a, b] = [behind({ priority: 'normal', calm: ago(20) }), behind({ calm: ago(20) })];
    expect(at([walk, a, b])).toMatchObject([{ back: false }, { back: false }, { back: true, why: 'in the background: "normal" (normal) comes back first' }]);
    expect(backs([walk, { ...a, back: null }, b])).toEqual([false, false, false]);
  });

  it('leaves what was there before it began, and nobody follows that one', () => {
    expect(at([task({ priority: 'high', back: 0, gets: 1 }), low()])).toMatchObject([{ back: true, why: 'in the background, as before it began' }, { back: false }]);
  });

  it('lets a task that is held there go on first, and take it from there', () => {
    const held = behind({ state: 'held', pausable: true, held: ago(20), gets: 0 });
    expect(at([hungry(), held])[1]).toMatchObject({ does: 'hold', back: true });
    expect(at([held], 1)[0]).toMatchObject({ does: 'run', back: true });
    expect(at([hungry(), behind({ pausable: true })])[1]).toMatchObject({ does: 'hold', back: true });
  });

  it('in 4000 random situations is never for the more important one of two that are alike', () => {
    const r = random(20261228);
    let there = 0;
    for (let i = 0; i < 4000; i++) {
      const time = (max: number) => (r.next() < 0.4 ? null : ago(r.below(max)));
      const tasks = Array.from({ length: 2 + r.below(5) }, () => {
        const [gets, misses] = [r.next() * 3, r.next() * 2];
        return task({
          priority: r.pick(PRIORITIES),
          beat: ago(r.next() < 0.1 ? 20 : 1),
          since: ago(r.below(900)),
          gets,
          misses,
          wants: gets + misses,
          short: time(30),
          back: time(60),
          calm: time(20),
        });
      });
      const reading = machine({ cpu: r.next(), cores: r.pick([2, 10]) });
      const rows = plan(tasks, reading, true);
      const rank = (t: Task) => PRIORITIES.indexOf(t.priority);
      const best = Math.max(...tasks.filter((t) => t.beat === ago(1)).map(rank));
      tasks.forEach((a, m) => {
        if (rows[m]!.back) there++;
        if (rank(a) >= best) expect(rows[m]!.back, `${i}`).toBe(false);
        for (const b of tasks) {
          if (rank(a) <= rank(b) || a.beat !== b.beat) continue;
          const twins = decide({ tasks: tasks.map((t) => (t === a ? { ...b, id: a.id, priority: a.priority } : t)), reading, now: NOW, background: true });
          expect(Number(twins.get(a.id)!.back), `${i}`).toBeLessThanOrEqual(Number(twins.get(b.id)!.back));
        }
      });
    }
    expect(there).toBeGreaterThan(1000);
  });
});

describe('machine power: other machines', () => {
  /** cores, GB in all, and GB that the system and other programs keep */
  const MACHINES: [string, number, number, number][] = [
    ['2 cores, 4 GB', 2, 4, 1.4],
    ['4 cores, 8 GB', 4, 8, 3.5],
    ['8 cores, 8 GB', 8, 8, 4.5],
    ['4 cores, 16 GB, a container with a limit', 4, 16, 0.2],
    ['10 cores, 32 GB', 10, 32, 8],
    ['32 cores, 128 GB', 32, 128, 6],
    ['128 cores, 512 GB', 128, 512, 10],
  ];
  interface Job {
    t: Task;
    at: number;
    workers: number;
    left: number;
    got: number;
  }
  /**
   * Two tasks of each priority that nobody described, on such a machine: each starts the workers that it is told, one core and
   * 1 GB for each, and has work for a minute of half the machine. The processor goes to them by their shares, on a Mac first to
   * those that are not in the background. Two seconds from look to look. `apart`: seconds from one priority to the next, the
   * least important first. For two that ran beside each other `pairs` has what each got of what it could use in that time.
   */
  const day = ([, cores, total, taken]: (typeof MACHINES)[number], mac: boolean, apart: number) => {
    let now = NOW;
    let jobs: Job[] = PRIORITIES.flatMap((priority, i) =>
      ['a', 'b'].map((x) => ({ t: waiting({ priority, name: `${priority} ${x}`, since: NOW + i * apart * 1000, calm: null }), at: NOW + i * apart * 1000, workers: 0, left: cores * 30, got: 0 })),
    );
    const [starts, pairs] = [[] as Job[], new Map<string, [number, number]>()];
    for (; jobs.length; now += 2000) {
      if (now > NOW + 3600e3) throw new Error(`still there: ${jobs.map((j) => `${j.t.name} ${j.t.state}`).join(', ')}`);
      const here = jobs.filter((j) => j.at <= now);
      const up = here.filter((j) => j.t.state === 'running');
      const weight = (j: Job) => (mac ? (j.t.back === null ? 1 : 1e-6) : 1.25 ** -GIVES[j.t.priority].nice);
      let [room, open] = [cores, up];
      while (open.length && room > 1e-9) {
        const share = room / open.reduce((sum, j) => sum + weight(j), 0);
        const full = open.filter((j) => j.workers <= share * weight(j) + 1e-9);
        for (const j of full.length ? full : open) j.got = full.length ? j.workers : share * weight(j);
        room = full.length ? room - full.reduce((sum, j) => sum + j.workers, 0) : 0;
        open = open.filter((j) => full.length && !full.includes(j));
      }
      for (const j of up) {
        j.left -= j.got * 2;
        j.t = { ...j.t, ...feel(j.t, { ran: j.got, waited: j.workers - j.got }, cores, now), used: j.workers * GB };
        for (const k of up)
          if (k !== j && now - Math.max(j.t.started!, k.t.started!) >= 20_000) {
            const [a, b] = pairs.get(`${j.t.name} > ${k.t.name}`) ?? [0, 0];
            pairs.set(`${j.t.name} > ${k.t.name}`, [a + j.got / j.workers, b + k.got / k.workers]);
          }
      }
      const free = total - taken - up.reduce((sum, j) => sum + j.workers, 0);
      // each starts only while the last reserve is there, and has one worker at least
      expect(free).toBeGreaterThanOrEqual(0.5);
      const reading = { ...machine({ cores, cpu: 1 - room / cores, free }), disk: null };
      for (const j of here) {
        j.t.beat = now;
        const row = decide({ tasks: here.map((x) => x.t), reading, now, background: mac }).get(j.t.id)!;
        if (row.does !== 'start') {
          j.t = { ...j.t, calm: row.calm, back: row.back ? (j.t.back ?? now) : null };
          continue;
        }
        j.workers = workersFor({ priority: j.t.priority, cores, free: free * GB, asked: null });
        expect(j.workers).toBeGreaterThanOrEqual(1);
        expect(j.workers).toBeLessThanOrEqual(Math.min(cores, Math.max(1, free - 1.5)));
        j.t = { ...j.t, state: 'running', started: now, calm: null };
        starts.push(j);
      }
      jobs = jobs.filter((j) => j.left > 0);
    }
    return { starts, pairs };
  };
  const rank = (name: string) => PRIORITIES.indexOf(name.split(' ')[0] as Priority);

  it.each(MACHINES)('%s: every task starts, the more important one first and with more', (...m) => {
    let more = 0;
    for (const mac of [false, true]) {
      const { starts } = day(m, mac, 0);
      expect(starts.map((j) => rank(j.t.name))).toEqual([3, 3, 2, 2, 1, 1, 0, 0]);
      const late = day(m, mac, 40);
      expect(late.starts).toHaveLength(8);
      for (const [pair, [a, b]] of late.pairs) {
        const [x, y] = pair.split(' > ').map(rank);
        if (x! > y!) expect(a, `${pair}, on a Mac: ${mac}`).toBeGreaterThanOrEqual(b);
        if (x! > y! && a > b) more++;
      }
    }
    // on the small ones a task runs alone, or beside another one for which there are cores enough
    if (m[2] >= 16) expect(more).toBeGreaterThan(20);
  });
});
