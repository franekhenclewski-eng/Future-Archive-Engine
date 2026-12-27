/**
 * The layer of scripts/lib/machine-power.mjs that touches the system: with recorded files, in a small simulated machine
 * (`World`, in which the real `power run` loops share four cores and the memory), and with a few real programs. What it
 * decides is in tests/machine-power.test.ts.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GB, windowsQuery } from '../scripts/lib/machine-load.mjs';
import type { Reading } from '../scripts/lib/machine-load.mjs';
import {
  byAutogroup,
  classScript,
  familiesOf,
  familyOf,
  format,
  give,
  GIVES,
  groupsOf,
  isTask,
  look,
  manage,
  measure,
  openRegistry,
  parseArgs,
  parseLocks,
  parsePsTasks,
  parseRules,
  parseStat,
  patiently,
  PRIORITIES,
  processes,
  run,
  set,
  status,
  SYSTEM,
  TIMES,
  untouchable,
  windowsCommand,
} from '../scripts/lib/machine-power.mjs';
import type { Look, OwnProcess, Priority, Process, Registry, System, Task } from '../scripts/lib/machine-power.mjs';

const uid = SYSTEM.uid;
/** What needs sessions, signals, modes or links of Linux and macOS; what needs Windows. */
const elsewhere = it.runIf(process.platform !== 'win32');
const onWindows = it.runIf(process.platform === 'win32');
const dirs: string[] = [];
const folder = () => {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'power-test-')));
  return dirs.at(-1)!;
};
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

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

interface Sim {
  pid: number;
  ppid: number;
  sid: number;
  start: number;
  uid: number;
  cwd: string;
  stopped: boolean;
  nice: number;
  oom: number;
  /** cores it wants, one thread for each */
  wants: number;
  /** core seconds left; it ends when there are none */
  work: number;
  memory: number;
  /** what it grows to, at a tenth of a GB a second */
  grows: number;
  ran: number;
  waited: number;
  got: number;
  end?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

/**
 * A machine with four cores and 16 GB: Linux with autogroup. Every process leads a session. The processor goes to the
 * processes by the weight of their session's nice value, as the kernel does it. Its time is the fake one of vitest.
 */
class World implements System {
  platform = 'linux';
  uid = 1000;
  pid = 50;
  procs = new Map<number, Sim>();
  signals: [number, string][] = [];
  locks = '';
  taken = 3 * GB;
  cores = 4;
  private last = Date.now();
  private next = 1000;
  constructor(public registry: Registry) {
    this.add({ pid: 1, ppid: 0, uid: 0 });
    this.add({ pid: 40, ppid: 1 });
    this.add({ pid: 50, ppid: 40 });
  }
  add(o: Partial<Sim>): Sim {
    const pid = o.pid ?? ++this.next;
    const p: Sim = {
      pid,
      ppid: 1,
      sid: pid,
      start: this.next * 10,
      uid: 1000,
      cwd: '/',
      stopped: false,
      nice: 0,
      oom: 0,
      wants: 0,
      work: Infinity,
      memory: 0,
      grows: 0,
      ran: 0,
      waited: 0,
      got: 0,
      ...o,
    };
    this.procs.set(pid, p);
    return p;
  }
  /** Lets the machine work until now. */
  step() {
    const dt = (Date.now() - this.last) / 1000;
    this.last = Date.now();
    const up = [...this.procs.values()].filter((p) => p.wants > 0 && !p.stopped);
    let left = this.cores;
    let open = up;
    for (const p of this.procs.values()) p.got = 0;
    while (open.length && left > 1e-9) {
      const weight = (p: Sim) => 1.25 ** -p.nice;
      const all = open.reduce((sum, p) => sum + weight(p), 0);
      const full = open.filter((p) => p.wants <= (left * weight(p)) / all + 1e-9);
      for (const p of full.length ? full : open) p.got = full.length ? p.wants : (left * weight(p)) / all;
      left = full.length ? left - full.reduce((sum, p) => sum + p.wants, 0) : 0;
      open = full.length ? open.filter((p) => !full.includes(p)) : [];
    }
    for (const p of up) {
      p.ran += p.got * dt;
      p.waited += (p.wants - p.got) * dt;
      p.work -= p.got * dt;
      p.memory = Math.min(p.grows, p.memory + 0.1 * GB * dt);
      if (p.work <= 0) this.quit(p, 0, null);
    }
  }
  quit(p: Sim, code: number | null, signal: NodeJS.Signals | null) {
    this.procs.delete(p.pid);
    p.end?.(code, signal);
  }
  get free() {
    return 16 * GB - this.taken - [...this.procs.values()].reduce((sum, p) => sum + p.memory, 0);
  }
  read = async ({ ms }: { ms: number }): Promise<Reading> => {
    await sleep(ms);
    this.step();
    const cpu = [...this.procs.values()].reduce((sum, p) => sum + p.got, 0) / this.cores;
    const memory = { total: 16 * GB, available: this.free, swapUsed: 0, pressure: null };
    return { at: new Date().toISOString(), platform: 'linux', cores: this.cores, cpu, load: [0, 0, 0], memory, disk: null, programs: null, verdict: { level: 'room', reasons: [] } };
  };
  private at(pid: string) {
    const p = this.procs.get(Number(pid));
    if (!p) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    return p;
  }
  file = (name: string): string => {
    if (name === '/proc/sys/kernel/sched_autogroup_enabled') return '1\n';
    if (name === '/proc/self/cgroup') return '1:cpu:/\n';
    if (name === '/proc/self/schedstat') return '5 5 5\n';
    if (name === '/proc/locks') return this.locks;
    const [, pid, what, tid] = /^\/proc\/(\d+)\/(\w+)(?:\/(\d+)\/schedstat)?$/.exec(name) ?? [];
    if (!pid) throw new Error(`no ${name}`);
    const p = this.at(pid);
    const threads = Math.max(1, Math.ceil(p.wants));
    if (tid) return `${Math.round((p.ran * 1e9) / threads)} ${Math.round((p.waited * 1e9) / threads)} 1\n`;
    if (what === 'stat') return `${p.pid} (a (b) c) ${p.stopped ? 'T' : 'R'} ${p.ppid} ${p.sid} ${p.sid} 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${p.start} 0 0\n`;
    if (what === 'status') return `Name:\ta\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\nRssAnon:\t${Math.round(p.memory / 1024)} kB\nRssFile:\t999 kB\nRssShmem:\t0 kB\n`;
    if (what === 'autogroup') return `/autogroup-${p.sid} nice ${p.nice}\n`;
    if (what === 'oom_score_adj') return `${p.oom}\n`;
    throw new Error(`no ${name}`);
  };
  list = (dir: string) => {
    if (dir === '/proc') return ['self', 'locks', ...[...this.procs.keys()].map(String)];
    const p = this.at(/^\/proc\/(\d+)\/task$/.exec(dir)![1]!);
    return Array.from({ length: Math.max(1, Math.ceil(p.wants)) }, (_, i) => String(p.pid * 100 + i));
  };
  link = (name: string) => this.at(/^\/proc\/(\d+)\/cwd$/.exec(name)![1]!).cwd;
  tool = () => null;
  write = (name: string, text: string) => {
    const [, pid, what] = /^\/proc\/(\d+)\/(autogroup|oom_score_adj)$/.exec(name)!;
    const p = this.at(pid!);
    if (p.uid !== this.uid) throw Object.assign(new Error('not yours'), { code: 'EACCES' });
    p[what === 'autogroup' ? 'nice' : 'oom'] = Number(text);
  };
  getNice = (_id: number) => 0;
  setNice = (_id: number, _nice: number): void => {
    throw new Error('with autogroup nobody sets a nice value');
  };
  kill = (pid: number, signal: NodeJS.Signals | 0) => {
    if (signal === 0) return;
    this.signals.push([pid, signal]);
    const p = this.at(String(-pid));
    if (signal === 'SIGSTOP') p.stopped = true;
    else if (signal === 'SIGCONT') p.stopped = false;
    else this.quit(p, null, signal);
  };
  /** what the next started commands are like, by their name */
  commands = new Map<string, Partial<Sim>>();
  spawned: { name: string; pid: number; env: NodeJS.ProcessEnv; detached?: boolean }[] = [];
  exists = (_path: string) => true;
  ask = (_script: string): Promise<string | null> => Promise.reject(new Error('there is no PowerShell here'));
  spawn = (cmd: string, _args: string[], options: { env?: NodeJS.ProcessEnv; detached?: boolean }): ChildProcess => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    if (cmd === '/bin/sh') {
      let groups: number[] = [];
      const stdin = new EventEmitter() as EventEmitter & Record<string, unknown>;
      stdin.write = (line: string, done?: () => void) => {
        groups = line.trim().split(' ').filter(Boolean).map(Number);
        done?.();
      };
      stdin.end = () => groups.forEach((g) => this.kill(g, 'SIGCONT'));
      child.stdin = stdin;
      return child as unknown as ChildProcess;
    }
    const p = this.add({ ppid: this.pid, ...this.commands.get(cmd) });
    p.end = (code, signal) => child.emit('exit', code, signal);
    child.pid = p.pid;
    this.spawned.push({ name: cmd, pid: p.pid, env: options.env!, detached: options.detached });
    return child as unknown as ChildProcess;
  };
}

/** Milliseconds from 1601, where Windows begins to count, to 1970. */
const SINCE_1601 = 11_644_473_600_000;
/** What Node calls the classes, and a nice value whose weight is next to nothing beside that of the class above it. */
const CLASS = { Normal: [0, 0, 8], BelowNormal: [10, 60, 6], Idle: [19, 120, 4] } as const;
type Class = keyof typeof CLASS;

/** The same machine with Windows: classes instead of shares, children that take them over, and a PowerShell that takes a second. */
class WindowsWorld extends World {
  override platform = 'win32';
  override uid = -1;
  /** when PowerShell was asked */
  asked: number[] = [];
  seconds = 1;
  override add(o: Partial<Sim>): Sim {
    return super.add({ start: Date.now() + SINCE_1601, nice: this.procs.get(o.ppid ?? 1)?.nice ?? 0, ...o });
  }
  classOf = (p: Sim) => (Object.keys(CLASS) as Class[]).find((c) => CLASS[c][1] === p.nice)!;
  private sim(pid: number) {
    const p = this.procs.get(pid);
    if (!p) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    return p;
  }
  override getNice = (pid: number): number => CLASS[this.classOf(this.sim(pid))][0];
  override setNice = (pid: number, nice: number) => {
    this.sim(pid).nice = Object.values(CLASS).find((c) => c[0] === nice)![1];
  };
  override kill = (pid: number, signal: NodeJS.Signals | 0) => {
    if (signal !== 0) this.signals.push([pid, signal]);
    this.sim(pid);
  };
  override file = (name: string): string => {
    throw new Error(`no ${name} on Windows`);
  };
  override list = (dir: string): string[] => {
    throw new Error(`no ${dir} on Windows`);
  };
  override exists = (file: string) => file.endsWith('.exe');
  override ask = async (script: string): Promise<string | null> => {
    this.asked.push(performance.now());
    await sleep(this.seconds * 1000);
    this.step();
    if (script === windowsQuery(0)) {
      // 100 ns, in which no two processes begin together
      const time = (ms: number, more = 0) => String(BigInt(ms) * 10_000n + BigInt(more));
      return [
        time(Date.now() + SINCE_1601),
        ...[...this.procs.values()].map((p) => [p.pid, p.ppid, time(p.start, p.pid), Math.round(p.ran * 1e7), Math.round(p.memory), CLASS[this.classOf(p)][2], 'a b.exe'].join(' ')),
      ].join('\n');
    }
    // the script of classScript, as PowerShell would follow it
    const name = /PriorityClass = '(\w+)'/.exec(script)![1] as Class;
    for (const [, pid, start] of script.matchAll(/(\d+) = (\d+)/g)) {
      const p = this.procs.get(Number(pid));
      if (p && Math.abs(p.start - Number(start)) < 2) p.nice = CLASS[name][1];
    }
    return '';
  };
}

const command = (name: string, priority: Priority, o: Partial<Parameters<typeof run>[0]> = {}) => ({ name, priority, memory: null, pausable: false, wait: 30, command: [name], ...o });
/** Lets `seconds` of the simulated time pass, half a second at a time, and looks at the world after each; true ends it. */
async function pass(world: World, seconds: number, each: () => unknown = () => {}) {
  for (let i = 0; i < seconds * 2; i++) {
    await vi.advanceTimersByTimeAsync(500);
    world.step();
    if (each() === true) return;
  }
}
const simulated = <W extends World = World>(Kind: new (registry: Registry) => W = World as never) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: 1_800_000_000_000 });
  const registry = openRegistry({ uid, dir: path.join(folder(), 'registry') });
  const world = new Kind(registry);
  const said: string[] = [];
  const deps = { system: world as World, registry, read: world.read, env: {}, say: (line: string) => said.push(line) };
  return { world, registry, deps, said, by: (name: string) => world.procs.get(world.spawned.find((s) => s.name === name)?.pid ?? -1) };
};

describe('machine power: `power run` in a simulated machine', () => {
  it('gives a critical task almost everything while it wants it, and the others the whole machine when it does not', async () => {
    const { world, deps, by } = simulated();
    world.commands.set('slow', { wants: 4 });
    world.commands.set('walk', { wants: 4, work: 200 });
    const slow = run(command('slow', 'low'), deps);
    await pass(world, 5);
    expect(by('slow')).toMatchObject({ nice: 19, oom: 500, got: 4 });
    const walk = run(command('walk', 'critical'), deps);
    await pass(world, 5);
    expect(by('walk')).toMatchObject({ nice: 0, oom: 0 });
    expect(by('walk')!.got).toBeGreaterThan(3.9);
    await pass(world, 50);
    expect(await walk).toBe(0);
    expect(by('slow')!.got).toBe(4);
    world.kill(-by('slow')!.pid, 'SIGKILL');
    await pass(world, 1);
    expect(await slow).toBe(128 + 9);
    expect(deps.registry.read()).toEqual({ tasks: [], ignored: [] });
  });

  it('tells a command how many workers it gets, and leaves a number that the caller chose', async () => {
    const { world, deps } = simulated();
    world.commands.set('a', { wants: 1, work: 1 });
    const envs = [{}, { VITEST_MAX_WORKERS: '7', KEPT: 'x' }];
    for (const env of envs) {
      const code = run(command('a', 'normal'), { ...deps, env });
      await pass(world, 10);
      expect(await code).toBe(0);
    }
    expect(world.spawned.map((s) => s.env)).toEqual([
      { FAE_POWER_WORKERS: '2', VITEST_MAX_WORKERS: '2' },
      { FAE_POWER_WORKERS: '2', VITEST_MAX_WORKERS: '7', KEPT: 'x' },
    ]);
  });

  it('holds a pausable task while a more important one misses much, for the longest hold at most, and lets it run in between', async () => {
    const { world, deps, by } = simulated();
    world.commands.set('lint', { wants: 4, work: 2000 });
    world.commands.set('walk', { wants: 4, work: 1500 });
    const lint = run(command('lint', 'low', { pausable: true }), deps);
    await pass(world, 5);
    // programs that nobody manages, so that `walk` misses much
    for (let i = 0; i < 3; i++) world.add({ wants: 1 });
    const walk = run(command('walk', 'critical'), deps);
    let [held, longest, runs, ran] = [0, 0, 0, 0];
    const lengths: number[] = [];
    await pass(world, 900, () => {
      const [a, b] = [by('lint'), by('walk')];
      if (!a || !b) return;
      // as if the shares had no effect here: then only holding helps
      a.nice = 0;
      if (a.stopped) {
        held += 0.5;
        longest = Math.max(longest, held);
        if (ran) lengths.push(ran);
        ran = 0;
      } else {
        if (held) runs++;
        held = 0;
        if (runs) ran += 0.5;
      }
    });
    expect(longest).toBeGreaterThan(290);
    expect(longest).toBeLessThanOrEqual((TIMES.hold + 2 * TIMES.tick) / 1000);
    expect(lengths.length).toBeGreaterThan(0);
    for (const s of lengths) expect(s).toBeGreaterThanOrEqual((TIMES.slice - TIMES.tick) / 1000);
    for (const p of [by('walk'), by('lint')]) if (p) world.kill(-p.pid, 'SIGTERM');
    await pass(world, 3);
    expect([await walk, await lint]).toEqual([143, 143]);
  });

  it('ends with 3 when its turn does not come in time, and is no longer in the registry', async () => {
    const { world, deps, said, registry } = simulated();
    world.add({ wants: 4 });
    const code = run(command('build', 'normal', { wait: 2 }), deps);
    await pass(world, 125);
    expect(await code).toBe(3);
    expect(said).toEqual(['"build" (normal) waits: processor 100 % in use', '"build": no room after 2 min']);
    expect([world.spawned, registry.read().tasks]).toEqual([[], []]);
  });

  it('refuses memory that the machine does not have, instead of waiting for it', async () => {
    const { deps, registry, world } = simulated();
    const code = run(command('build', 'high', { memory: 17 }), deps).catch((e: Error) => e.message);
    await pass(world, 3);
    expect(await code).toBe('17 GB of memory never fit: there are 16 GB in all');
    expect(registry.read().tasks).toEqual([]);
  });

  it('takes another priority while it waits and while it runs', async () => {
    const { world, deps, by, registry } = simulated();
    world.add({ wants: 4 });
    world.commands.set('build', { wants: 1 });
    const code = run(command('build', 'low'), deps);
    await pass(world, 5);
    expect(by('build')).toBeUndefined();
    expect(set({ task: 'build', priority: 'critical' }, deps)).toBe('"build": low -> critical');
    await pass(world, 5);
    expect(by('build')).toMatchObject({ nice: 0 });
    set({ task: registry.read().tasks[0]!.id, priority: 'normal' }, deps);
    await pass(world, 5);
    expect(by('build')).toMatchObject({ nice: 13, oom: 250 });
    expect(() => set({ task: 'other', priority: 'low' }, deps)).toThrow('no task "other"');
    world.kill(-by('build')!.pid, 'SIGTERM');
    await pass(world, 3);
    expect(await code).toBe(143);
  });

  it('steps back when another claim appears beside its own, and starts when that one is gone', async () => {
    const { world, deps, registry } = simulated();
    let other: Task | null = null;
    // the other one wrote its claim between our look and our claim: it has the same priority and came first
    const write = (t: Task) => {
      registry.write(t);
      if (t.state !== 'starting' || other) return;
      other = { ...t, id: '00000001', name: 'other', since: t.since - 1, holder: [40, world.procs.get(40)!.start], beat: Date.now() + 10_000 };
      registry.write(other);
    };
    const code = run(command('build', 'normal'), { ...deps, registry: { ...registry, write } });
    await pass(world, 10);
    expect([other!.state, world.spawned]).toEqual(['starting', []]);
    world.commands.set('build', { wants: 1, work: 1 });
    registry.remove('00000001');
    await pass(world, 20);
    expect(await code).toBe(0);
  });

  it('gives a task the share of a more important one that waits for its lock', async () => {
    const { world, deps, by } = simulated();
    world.commands.set('side', { wants: 1 });
    world.commands.set('walk', { wants: 1 });
    const all = [run(command('side', 'low', { pausable: true }), deps), run(command('walk', 'critical'), deps)];
    await pass(world, 15);
    expect(by('side')).toMatchObject({ nice: 19 });
    world.locks = `1: FLOCK  ADVISORY  WRITE ${by('side')!.pid} fe:00:7 0 EOF\n1: -> FLOCK  ADVISORY  WRITE ${by('walk')!.pid} fe:00:7 0 EOF\n`;
    await pass(world, 5);
    expect(by('side')).toMatchObject({ nice: 0, oom: 0, stopped: false });
    world.locks = '';
    await pass(world, 5);
    expect(by('side')).toMatchObject({ nice: 19, oom: 500 });
    for (const name of ['side', 'walk']) world.kill(-by(name)!.pid, 'SIGTERM');
    await pass(world, 3);
    await Promise.all(all);
  });

  it.each([
    [3, World],
    [13, World],
    [20, World],
    [4, WindowsWorld],
    [5, WindowsWorld],
  ] as const)('on random day %d of eight tasks: no flutter, no more memory than there is, nothing held for ever, everything ends, nothing else is touched', async (seed, Kind) => {
    let holds = 0;
    const { world, deps, registry } = simulated<World>(Kind);
    const r = random(seed);
    const strangers = [world.add({ wants: r.next() * 2 }), world.add({ uid: 2000, wants: 1 })];
    const tasks = Array.from({ length: 8 }, (_, i) => {
      const memory = r.next() < 0.7 ? 1 + r.below(5) : null;
      const name = `t${i}`;
      world.commands.set(name, { wants: 1 + r.below(4), work: 20 + r.below(400), grows: (memory ?? r.next() * 2) * GB });
      return { at: r.below(120), o: command(name, r.pick(PRIORITIES), { memory, pausable: r.next() < 0.6, wait: 60 }) };
    });
    const codes = new Map<string, number>();
    const starts = new Map<string, number[]>();
    const was = new Map<string, boolean>();
    const worse = new Map<string, number>();
    let t = 0;
    await pass(world, 5400, () => {
      if (codes.size === tasks.length) return true;
      for (const x of tasks) if (x.at === t) void run(x.o, deps).then((code) => codes.set(x.o.name, code));
      t += 0.5;
      if (world.free <= 0) expect.fail(`seed ${seed}, ${t} s: no memory left`);
      const up = world.spawned.flatMap((s) => world.procs.get(s.pid) ?? []).map((p) => ({ p, o: tasks.find((x) => x.o.name === world.spawned.find((s) => s.pid === p.pid)!.name)!.o }));
      for (const { p, o } of up) {
        if (p.stopped && !was.get(o.name)) {
          if (!o.pausable) expect.fail(`seed ${seed}, ${t} s: ${o.name} is held`);
          starts.set(o.name, [...(starts.get(o.name) ?? []), t]);
          holds++;
        }
        was.set(o.name, p.stopped);
        // of two that want the same, the more important one gets no less, but for the few seconds until everybody has looked
        for (const other of up) {
          const key = `${o.name} ${other.o.name}`;
          const less = PRIORITIES.indexOf(o.priority) > PRIORITIES.indexOf(other.o.priority) && o.pausable === other.o.pausable && p.wants === other.p.wants && p.got < other.p.got - 0.01;
          const long = less ? (worse.get(key) ?? 0) + 0.5 : 0;
          worse.set(key, long);
          if (long > 3 * (TIMES.tick / 1000)) expect.fail(`seed ${seed}, ${t} s: ${key} for ${long} s`);
        }
      }
      return false;
    });
    expect([...codes.values()], `seed ${seed}`).toEqual(tasks.map(() => 0));
    for (const at of starts.values()) at.forEach((s, i) => i && expect(s - at[i - 1]!).toBeGreaterThanOrEqual((TIMES.slice - TIMES.tick) / 1000));
    const own = new Set(world.spawned.map((s) => -s.pid));
    expect(world.signals.filter(([pid]) => !own.has(pid))).toEqual([]);
    expect(strangers.map((p) => [p.nice, p.oom, p.stopped])).toEqual([
      [0, 0, false],
      [0, 0, false],
    ]);
    expect(registry.read().tasks).toEqual([]);
    // of the first twenty days those with the most holds
    expect(holds > 0).toBe(Kind === World);
  });
});

describe('machine power: `power run` in a simulated Windows', () => {
  const on = () => {
    const s = simulated(WindowsWorld);
    // a command has the name of its file, without the ending
    const start = (name: string, priority: Priority, o: Parameters<typeof command>[2] = {}) => run(command(name, priority, { command: [`${name}.exe`], ...o }), s.deps);
    return { ...s, start, by: (name: string) => s.by(`${name}.exe`) };
  };
  const names = (world: WindowsWorld, ...ps: (Sim | null | undefined)[]) => ps.map((p) => world.classOf(p!));

  it('gives the class at once, holds nothing, and gives a more important task what it wants', async () => {
    const { world, start, by, deps, registry } = on();
    world.commands.set('slow.exe', { wants: 4 });
    world.commands.set('walk.exe', { wants: 4, work: 200 });
    const slow = start('slow', 'low', { pausable: true });
    await pass(world, 4);
    const child = world.add({ ppid: by('slow')!.pid, wants: 1, memory: GB, grows: GB });
    expect(names(world, by('slow'), child)).toEqual(['Idle', 'Idle']);
    // PowerShell is asked after ten seconds: only then somebody knows that the processor is full of what gives way
    const walk = start('walk', 'high');
    await pass(world, 5);
    expect(by('walk')).toBeUndefined();
    await pass(world, 10);
    const a = registry.read().tasks.find((t) => t.name === 'slow')!;
    expect(a).toMatchObject({ pausable: false, used: GB, note: 'Windows holds no program', wants: a.gets });
    expect(a.sessions.map(([pid]) => pid)).toEqual([by('slow')!.pid, child.pid]);
    expect(a.gets).toBeGreaterThan(3.9);
    expect(names(world, by('walk'))).toEqual(['BelowNormal']);
    expect(by('walk')!.got).toBeGreaterThan(3.9);
    const s = status({ rules: null }, deps);
    await pass(world, 2);
    const told = (await s).tasks.map((t) => [t.name, t.share.nice, t.misses, t.does].join());
    expect(told).toEqual(['walk,10,,run', 'slow,19,,run']);
    expect(format(await s)).toMatch(/low +slow .* gets 4 cores  .*\(Windows holds no program\)/);
    await pass(world, 60);
    expect(await walk).toBe(0);
    // a window of its own is what `detached` would give the command there
    expect(world.spawned.map((x) => x.detached)).toEqual([false, false]);
    world.quit(by('slow')!, 7, null);
    await pass(world, 1);
    expect(await slow).toBe(7);
    expect([world.signals, registry.read().tasks]).toEqual([[], []]);
  });

  it('gives another class to the whole tree, and to nobody who got a number of it meanwhile', async () => {
    const { world, start, by, deps } = on();
    const code = start('build', 'low');
    await pass(world, 4);
    const root = by('build')!;
    const [child, gone] = [world.add({ ppid: root.pid }), world.add({ ppid: root.pid })];
    await pass(world, 1);
    const grandchild = world.add({ ppid: child.pid });
    const stranger = world.add({ nice: 120 });
    await pass(world, 10);
    set({ task: 'build', priority: 'critical' }, deps);
    // between the list and the change one of them ends, and a program of somebody else gets its number
    let other: Sim | null = null;
    await pass(world, 6, () => {
      if (world.asked.length < 3 || other) return;
      world.procs.delete(gone.pid);
      other = world.add({ pid: gone.pid, nice: 120 });
    });
    expect(world.asked).toHaveLength(3);
    expect(names(world, root, child, grandchild, stranger, other)).toEqual(['Normal', 'Normal', 'Normal', 'Idle', 'Idle']);
    set({ task: 'build', priority: 'normal' }, deps);
    await pass(world, 6);
    expect(names(world, root, child, grandchild, stranger, other)).toEqual(['BelowNormal', 'BelowNormal', 'BelowNormal', 'Idle', 'Idle']);
    world.quit(root, 0, null);
    await pass(world, 1);
    expect(await code).toBe(0);
  });

  it('leaves what a part of the command gave up, and takes back what it took', async () => {
    const { world, start, by } = on();
    const code = start('build', 'normal');
    await pass(world, 4);
    const root = by('build')!;
    const [less, more] = [world.add({ ppid: root.pid, nice: 120 }), world.add({ ppid: root.pid, nice: 0 })];
    await pass(world, 15);
    expect(names(world, root, less, more)).toEqual(['BelowNormal', 'Idle', 'BelowNormal']);
    world.quit(root, 0, null);
    await pass(world, 1);
    expect(await code).toBe(0);
  });

  it('does not raise a command that takes a low class over from its caller', async () => {
    const { world, start, by } = on();
    world.commands.set('build.exe', { nice: 120 });
    const code = start('build', 'critical');
    await pass(world, 2);
    expect(names(world, by('build'))).toEqual(['Idle']);
    await pass(world, 15);
    expect(names(world, by('build'))).toEqual(['Idle']);
    world.quit(by('build')!, 0, null);
    await pass(world, 1);
    expect(await code).toBe(0);
  });

  it('leaves the program alone that gets the number of a command which ends while the list is made', async () => {
    const { world, start, by, deps, registry } = on();
    const code = start('build', 'low');
    await pass(world, 4);
    const { pid, end } = by('build')!;
    // `power run` has not heard of the end yet
    world.procs.delete(pid);
    const other = world.add({ pid, wants: 1, end });
    set({ task: 'build', priority: 'critical' }, deps);
    await pass(world, 6);
    set({ task: 'build', priority: 'normal' }, deps);
    await pass(world, 6);
    // two lists, and no change
    expect([world.asked.length, ...names(world, other), registry.read().tasks[0]!.sessions]).toEqual([2, 'Normal', []]);
    world.quit(other, 0, null);
    await pass(world, 1);
    expect(await code).toBe(0);
  });

  it('asks PowerShell for at most a hundredth of the time, and not at all for a short command', async () => {
    const { world, start } = on();
    world.commands.set('short.exe', { wants: 1, work: 5 });
    world.commands.set('long.exe', { wants: 1, work: 3000 });
    const short = start('short', 'normal');
    await pass(world, 20);
    expect([await short, world.asked.length]).toEqual([0, 0]);
    world.seconds = 3;
    const long = start('long', 'normal');
    await pass(world, 3010);
    expect(await long).toBe(0);
    expect(world.asked.length).toBeGreaterThan(5);
    world.asked.forEach((at, i) => i && expect(at - world.asked[i - 1]!).toBeGreaterThanOrEqual(300_000));
  });

  it('goes on without what PowerShell does not say', async () => {
    const { world, start, registry, deps } = on();
    world.commands.set('build.exe', { wants: 1, work: 500 });
    let n = 0;
    world.ask = () => (n++ % 2 ? Promise.reject(new Error('broken')) : Promise.resolve(null));
    const code = start('build', 'low');
    await pass(world, 100);
    expect(n).toBeGreaterThan(1);
    expect(registry.read().tasks[0]).toMatchObject({ state: 'running', gets: 0, sessions: [] });
    // nobody knows what it takes, which is not nothing
    const s = status({ rules: null }, deps);
    await pass(world, 2);
    expect((await s).tasks[0]).toMatchObject({ gets: null, misses: null, wants: null, used: null });
    expect(format(await s)).toMatch(/ running +cores and memory not measured /);
    await pass(world, 420);
    expect(await code).toBe(0);
  });

  it('sends nothing to a command, which hears the console by itself, and passes on how it ended', async () => {
    const { world, start, by } = on();
    const code = start('build', 'high');
    await pass(world, 3);
    process.emit('SIGBREAK', 'SIGBREAK');
    await pass(world, 5);
    expect(by('build')).toBeDefined();
    world.quit(by('build')!, 0xc000013a, null);
    await pass(world, 1);
    expect([await code, world.signals]).toEqual([3221225786, []]);
  });

  it('forgets a task whose `run` was ended, also when its number was given away, and no other', async () => {
    const { world, start, registry, deps, by } = on();
    const code = start('build', 'normal');
    await pass(world, 3);
    const t = registry.read().tasks[0]!;
    registry.write({ ...t, id: '00000001', name: 'ended', holder: [4711, null] });
    registry.write({ ...t, id: '00000002', name: 'given away', holder: [40, null], beat: Date.now() - TIMES.stale - 1 });
    const s = status({ rules: null }, deps);
    await pass(world, 2);
    expect([(await s).tasks, registry.read().tasks].map((list) => list.map((x) => x.name))).toEqual([['build'], ['build']]);
    // whoever slept is forgotten by the first one that looks, and writes its file again
    registry.remove(t.id);
    await pass(world, 3);
    expect(registry.read().tasks.map((x) => x.name)).toEqual(['build']);
    world.quit(by('build')!, 0, null);
    await pass(world, 1);
    expect(await code).toBe(0);
  });

  it('starts an exe as it is, and a batch file through cmd.exe with every argument whole', () => {
    const files = ['C:\\tools\\npm.cmd', 'C:\\tools\\node.exe', 'C:\\tools\\both.exe', 'C:\\tools\\both.cmd', 'D:\\my tools\\x.bat', './here.cmd'];
    const start = (...line: string[]) => windowsCommand(line, { Path: 'C:\\no;"D:\\my tools";C:\\tools\\' }, (file) => files.includes(file));
    const batch = (...line: string[]) => {
      const how = start(...line);
      if (how.error !== undefined) return how.error;
      expect(how.file).toMatch(/^[A-Z]:\\\w+\\System32\\cmd\.exe$/i);
      expect([how.args.slice(0, -1), how.options]).toEqual([['/d', '/s', '/v:off', '/c'], { windowsVerbatimArguments: true }]);
      return how.args.at(-1);
    };
    for (const line of [['node', 'a b', '"%x%"'], ['both'], ['C:\\other\\tool.exe', '%'], ['no-such-tool', '%']]) expect(start(...line)).toEqual({ file: line[0], args: line.slice(1) });
    expect(batch('npm', 'run', 'check')).toBe(String.raw`""C:\tools\npm.cmd" run check"`);
    expect(batch('x', '')).toBe(String.raw`""D:\my tools\x.bat" """`);
    expect(batch('./here.cmd', 'x')).toBe(String.raw`"".\here.cmd" x"`);
    expect(batch('missing.cmd')).toBe('ENOENT');
    const odd = [
      ...['a b', 'a&calc', 'a|b', '<x>', '^', '(x)', '!x!', 'a=b', 'a;b', 'a,b', "it's"].map((a) => [a, `"${a}"`]),
      ...['żółć', '--x', 'C:/a/*.ts', '@x/y'].map((a) => [a, a]),
      // before a quote every backslash counts twice
      ['C:\\end\\', '"C:\\end\\\\"'],
      ['C:\\a b\\\\', '"C:\\a b\\\\\\\\"'],
    ];
    for (const [given, passed] of odd) expect(batch('npm', given!, 'x'), given).toBe(`""C:\\tools\\npm.cmd" ${passed} x"`);
    for (const bad of ['"', '%PATH%', '5 %', 'a\nb', 'a\r', 'a\0b']) expect(batch('npm', 'x', bad), JSON.stringify(bad)).toMatch(/^a batch file cannot get/);
  });

  it('changes a class only with a script that opens the process and compares its start first', () => {
    const [a, b] = [
      { pid: 900, start: 13442859980000 },
      { pid: 901, start: 13442859970000 },
    ];
    const script = classScript([a, b], 19);
    expect(script).toContain('$starts = @{ 900 = 13442859980000; 901 = 13442859970000 }');
    expect(script).not.toMatch(/["`]/);
    // both starts are whole milliseconds, cut off or rounded
    expect(script).toMatch(/\$null = \$p\.Handle\nif \(\[Math\]::Abs\(\$p\.StartTime\.ToFileTimeUtc\(\) \/ 10000 - \$starts\[\$id\]\) -lt 2\) \{ \$p\.PriorityClass = 'Idle' \}/);
  });

  it('tries again while another program has a file open, for a fifth of a second, and only there', () => {
    const act = (fails: number, code: string) => {
      let n = 0;
      return () => {
        if (n++ < fails) throw Object.assign(new Error('open'), { code });
        return n;
      };
    };
    expect(patiently(act(3, 'EPERM'), true)).toBe(4);
    expect(() => patiently(act(99, 'EBUSY'), true)).toThrow('open');
    expect(() => patiently(act(1, 'ENOENT'), true)).toThrow('open');
    expect(() => patiently(act(1, 'EPERM'), false)).toThrow('open');
  });

  it('has its registry in the temporary folder of the account, and follows no link', () => {
    const dir = path.join(folder(), 'registry');
    const registry = openRegistry({ uid: -1, dir });
    registry.wish('abcdef01', 'high');
    expect([registry.wished('abcdef01'), registry.read()]).toEqual(['high', { tasks: [], ignored: [] }]);
    // a junction, which every account may make there
    fs.symlinkSync(dir, `${dir}-link`, 'junction');
    fs.writeFileSync(`${dir}-file`, '');
    for (const what of ['link', 'file']) expect(() => openRegistry({ uid: -1, dir: `${dir}-${what}` })).toThrow(/only this account can use/);
  });

  it('says that rules are for Linux only', async () => {
    const { deps } = on();
    await expect(manage({ rules: 'x', minutes: 1 }, deps)).rejects.toThrow(/on Linux only/);
    await expect(status({ rules: 'x' }, deps)).rejects.toThrow(/on Linux only/);
  });
});

/** A process as the lists have it. */
const proc = (pid: number, o: Partial<Process> = {}): Process => ({ pid, ppid: 1, pgid: pid, sid: pid, start: pid * 10, state: 'S', cpu: 0, ...o });
const own = (p: Process, mine: boolean | null = true): OwnProcess => ({ ...p, mine, memory: 0 });
const pids = (list: Process[]) => list.map((p) => p.pid).sort((a, b) => a - b);
/** A system made of files; what is not there throws, as on the real one. */
const files = (over: Partial<System>, content: Record<string, string> = {}): System => ({
  ...SYSTEM,
  platform: 'linux',
  uid: 1000,
  pid: 50,
  file: (p) => {
    if (content[p] === undefined) throw new Error(`no ${p}`);
    return content[p];
  },
  list: (dir) => {
    const inside = Object.keys(content).filter((p) => p.startsWith(`${dir}/`));
    if (!inside.length) throw new Error(`no ${dir}`);
    return [...new Set(inside.map((p) => p.slice(dir.length + 1).split('/')[0]!))];
  },
  link: () => '/',
  tool: () => null,
  write: (p, text) => {
    content[p] = text;
  },
  kill: () => {
    throw new Error('nothing may be sent a signal here');
  },
  getNice: () => 0,
  setNice: () => {},
  ...over,
});
/** The form of `ps -Ao pid=,ppid=,pgid=,uid=,rss=,state=,time=,lstart=` on macOS, from the source of its ps (print.c); the figures are made up. */
const MAC_PS = `    1     0     1     0   9000 Ss     1:02.50 Sun Dec 27 08:00:01 2026
   50    40    50   501  40000 S+     0:00.31 Sun Dec 27 15:46:27 2026
  900    50   900   501 524288 R      2:05.25 Sun Dec 27 15:46:30 2026
  901   900   900   501  80000 RN   123:00.00 Sun Dec  6 15:46:31 2026
  902     1   902    -2    100 T      0:00.00 Sun Dec 27 15:46:31 2026
`;
const calm: Look = { cores: 4, cpu: 0.2, load: [1, 1, 1], memory: { total: 16 * GB, available: 10 * GB, swapUsed: 0, pressure: null }, disk: null };

describe('machine power: which processes belong to a task', () => {
  it('reads a process on Linux, also when its name holds spaces and brackets', () => {
    const text = '42 (a (b) c) T 7 42 41 0 -1 4194304 100 0 0 0 250 50 0 0 39 19 1 0 98765 1000 10';
    expect(parseStat(text)).toEqual({ pid: 42, ppid: 7, pgid: 42, sid: 41, start: 98765, state: 'T', cpu: 3 });
  });

  it('reads the processes of a Mac, where the process group takes the place of the session', () => {
    const list = processes(files({ platform: 'darwin', tool: (cmd) => (cmd === '/bin/ps' ? MAC_PS : null) }));
    expect(list).toHaveLength(5);
    expect(list[2]).toEqual({ pid: 900, ppid: 50, pgid: 900, sid: 900, uid: 501, memory: GB / 2, state: 'R', cpu: 125.25, start: Date.UTC(2026, 11, 27, 15, 46, 30) / 1000 });
    expect([list[3]!.cpu, list[4]!.uid, list[4]!.state]).toEqual([7380, -2, 'T']);
    expect(parsePsTasks('ps: something went wrong\n\n')).toEqual([]);
  });

  it('takes the sessions of a task and what they started, also in a session of its own, and forgets a number that was given away', () => {
    const [cmd, child, browser, page] = [proc(100), proc(101, { ppid: 100, pgid: 100, sid: 100 }), proc(102, { ppid: 101 }), proc(103, { ppid: 102, pgid: 102, sid: 102 })];
    const other = proc(200);
    const sessions = new Map<number, number | null>([[100, 1000]]);
    expect(pids(familyOf([cmd, child, browser, page, other], sessions, new Set()))).toEqual([100, 101, 102, 103]);
    expect([...sessions]).toEqual([
      [100, 1000],
      [102, 1020],
    ]);
    // what stood between them is gone: the browser is still known by its session
    expect(pids(familyOf([cmd, { ...browser, ppid: 1 }, page, other], sessions, new Set()))).toEqual([100, 102, 103]);
    // 102 ended, and another program got its number
    expect(pids(familyOf([cmd, proc(102, { start: 5555 }), other], sessions, new Set()))).toEqual([100]);
    expect([...sessions.keys()]).toEqual([100]);
    expect(familyOf([other], sessions, new Set())).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('never touches itself, its caller or anything above it', () => {
    const list = [proc(1, { ppid: 0 }), proc(30, { ppid: 1 }), proc(40, { ppid: 30, sid: 40 }), proc(50, { ppid: 40, pgid: 50, sid: 40 }), proc(60, { ppid: 50 }), proc(70)];
    const never = untouchable(list, 50);
    expect([...never].sort((a, b) => a - b)).toEqual([0, 1, 30, 40]);
    // also when a session that was asked for holds them
    expect(
      pids(
        familyOf(
          list,
          new Map([
            [40, 400],
            [60, 600],
          ]),
          never,
        ),
      ),
    ).toEqual([60]);
  });

  it('holds only whole groups that belong to the task and to this account', () => {
    const [a, b, c, d] = [proc(100), proc(101, { pgid: 100 }), proc(102), proc(103, { pgid: 102 })];
    expect(groupsOf([a, b, c, d], [own(a), own(b), own(c), own(d)])).toEqual([
      [100, 1000],
      [102, 1020],
    ]);
    // one of another account in the group; one that does not belong to the task; one that has ended meanwhile does no harm
    expect(groupsOf([a, b, c, d], [own(a), own(b), own(c), own(d, false)]).map(([id]) => id)).toEqual([100]);
    expect(groupsOf([a, b, c, d], [own(a), own(c), own(d)]).map(([id]) => id)).toEqual([102]);
    expect(groupsOf([a, b], [own(a), own(b, null)]).map(([id]) => id)).toEqual([100]);
    expect(groupsOf([proc(5, { pgid: 1 }), proc(6, { pgid: 0 })], [own(proc(5, { pgid: 1 })), own(proc(6, { pgid: 0 }))])).toEqual([]);
  });
});

describe('machine power: measuring and sharing', () => {
  it('counts on Linux what every thread got and waited for since the last look', () => {
    const content: Record<string, string> = { '/proc/self/schedstat': '1 1 1\n', '/proc/100/task/100/schedstat': '9000000000 8000000000 5\n', '/proc/100/task/101/schedstat': '1000000000 0 5\n' };
    const system = files({}, content);
    const first = measure(system, [proc(100)], null, 2, calm);
    expect([first.ran, first.waited]).toEqual([0, 0]);
    content['/proc/100/task/100/schedstat'] = '12000000000 9000000000 5\n';
    // a thread that began since the last look counts whole; one that is older than that look, and was not known, does not
    content['/proc/100/task/102/schedstat'] = '1000000000 500000000 5\n';
    content['/proc/100/task/103/schedstat'] = '50000000000 0 5\n';
    const second = measure(system, [proc(100)], first.seen, 2, calm);
    expect([second.ran, second.waited]).toEqual([2, 0.75]);
  });

  it('without those figures takes the waiting from the load, at most what the processes that are ready did not get', () => {
    const mac = files({ platform: 'darwin' });
    const at = (load: number, states: string) => {
      const list = [...states].map((state, i) => proc(100 + i, { state, cpu: 10 }));
      const { seen } = measure(mac, list, null, 2, calm);
      return measure(
        mac,
        list.map((p) => ({ ...p, cpu: 11 })),
        seen,
        2,
        { ...calm, load: [load, 0, 0] },
      );
    };
    expect(at(4, 'RRR')).toMatchObject({ ran: 1.5, waited: 0 });
    expect(at(5, 'RRR')).toMatchObject({ ran: 1.5, waited: 1 });
    expect(at(20, 'RRR')).toMatchObject({ ran: 1.5, waited: 1.5 });
    expect(at(20, 'RSS')).toMatchObject({ ran: 1.5, waited: 0 });
  });

  it('knows where Linux shares between sessions, and where a control group comes first', () => {
    const on = { '/proc/sys/kernel/sched_autogroup_enabled': '1\n' };
    const at = (content: Record<string, string>) => byAutogroup(files({}, content));
    expect(at({ ...on, '/proc/self/cgroup': '4:memory:/box\n1:cpu,cpuacct:/\n0::/\n' })).toBe(true);
    expect(at({ ...on, '/proc/self/cgroup': '1:cpu,cpuacct:/box\n' })).toBe(false);
    expect(at({ ...on, '/proc/self/cgroup': '0::/user.slice/a.scope\n' })).toBe(true);
    expect(at({ ...on, '/proc/self/cgroup': '0::/user.slice/a.scope\n', '/sys/fs/cgroup/user.slice/cpu.weight': '100\n' })).toBe(false);
    expect(at({ '/proc/sys/kernel/sched_autogroup_enabled': '0\n', '/proc/self/cgroup': '0::/\n' })).toBe(false);
    expect(at({ '/proc/self/cgroup': '0::/\n' })).toBe(false);
    expect(byAutogroup(files({ platform: 'darwin' }, on))).toBe(false);
  });

  it('changes the value of a session once, in both directions, and leaves what an administrator put below 0 to a critical task', () => {
    const content: Record<string, string> = {
      '/proc/100/autogroup': '/autogroup-7 nice 0\n',
      '/proc/100/oom_score_adj': '0\n',
      '/proc/101/oom_score_adj': '300\n',
      '/proc/102/oom_score_adj': '900\n',
    };
    const system = files({}, content);
    const three = [100, 101, 102].map((pid) => own(proc(pid, { sid: 100 })));
    expect(give(system, three, GIVES.normal, null, true)).toBeNull();
    // the oom value only goes up: a browser marks its pages by itself
    expect(Object.values(content)).toEqual(['13', '250', '300\n', '900\n']);
    content['/proc/100/autogroup'] = '/autogroup-7 nice 13\n';
    give(system, three, GIVES.critical, GIVES.normal, true);
    expect(Object.values(content)).toEqual(['0', '0', '300\n', '900\n']);
    content['/proc/100/autogroup'] = '/autogroup-7 nice -9\n';
    give(system, three, GIVES.critical, null, true);
    expect(content['/proc/100/autogroup']).toBe('/autogroup-7 nice -9\n');
    give(system, three, GIVES.low, null, true);
    expect(content['/proc/100/autogroup']).toBe('19');
  });

  it('elsewhere raises the nice value of every thread, lowers only what it set, and says when the system refuses that', () => {
    const values = new Map([
      [100, 0],
      [101, 19],
    ]);
    const system = files(
      {
        getNice: (id) => values.get(id)!,
        setNice: (id, nice) => {
          if (nice < values.get(id)!) throw Object.assign(new Error('no'), { code: 'EACCES' });
          values.set(id, nice);
        },
      },
      { '/proc/100/task/100/x': '', '/proc/100/task/101/x': '' },
    );
    const procs = [own(proc(100))];
    expect(give(system, procs, GIVES.high, null, false)).toBeNull();
    // the thread with 19 made itself less important: that is the command's business
    expect([...values.values()]).toEqual([7, 19]);
    expect(give(system, procs, GIVES.normal, GIVES.high, false)).toBeNull();
    expect([...values.values()]).toEqual([13, 19]);
    expect(give(system, procs, GIVES.critical, GIVES.normal, false)).toBe('a larger share again needs administrator rights');
    expect([...values.values()]).toEqual([13, 19]);
    // on a Mac one value counts for the whole process
    values.set(100, 0);
    give({ ...system, platform: 'darwin' }, procs, GIVES.low, null, false);
    expect(values.get(100)).toBe(19);
  });

  it('leaves the processes of another account alone, and one that has ended', () => {
    const touched: string[] = [];
    const system = files(
      { write: (p) => touched.push(p), setNice: (id) => touched.push(String(id)) },
      { '/proc/100/autogroup': 'x nice 0', '/proc/100/oom_score_adj': '0', '/proc/100/task/100/x': '' },
    );
    for (const autogroup of [true, false]) give(system, [own(proc(100), false), own(proc(100), null)], GIVES.low, null, autogroup);
    expect(touched).toEqual([]);
  });

  it('reads who waits for whose lock', () => {
    const text =
      '1: FLOCK  ADVISORY  WRITE 30616 fe:00:2360997 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 31 fe:00:2360997 0 EOF\n1:  -> FLOCK  ADVISORY  WRITE 32 fe:00:2360997 0 EOF\n2: OFDLCK ADVISORY  READ -1 fe:00:1 0 EOF\n2: -> OFDLCK ADVISORY  WRITE -1 fe:00:1 0 EOF\n3: POSIX  ADVISORY  WRITE 33 fe:00:1 0 0\n';
    expect(parseLocks(text)).toEqual([{ pid: 30616, waiters: [31, 32] }]);
  });
});

describe('machine power: the registry', () => {
  const blank = (o: Partial<Task> = {}): Task => ({
    ...{ v: 1, id: 'abcdef01', kind: 'run', name: 'build', priority: 'normal', as: null, state: 'running', holder: [50, 500], since: 1, beat: 1, started: 1, asked: null, used: 0, pausable: true },
    ...{ gets: 0, misses: 0, wants: 0, short: null, held: null, freed: null, calm: null, sessions: [[100, 1000]], groups: [], note: null },
    ...o,
  });
  const here = () => {
    const dir = path.join(folder(), 'registry');
    return { dir, registry: openRegistry({ uid, dir }) };
  };

  elsewhere('is a folder and files that only this account can read, each replaced in one step', () => {
    const { dir, registry } = here();
    registry.write(blank());
    registry.write(blank({ used: 5 }));
    registry.wish('abcdef01', 'high');
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(dir).sort()).toEqual(['abcdef01.json', 'abcdef01.set']);
    for (const f of fs.readdirSync(dir)) expect(fs.statSync(path.join(dir, f)).mode & 0o777).toBe(0o600);
    expect(registry.read()).toEqual({ tasks: [blank({ used: 5 })], ignored: [] });
    expect([registry.wished('abcdef01'), registry.wished('00000000')]).toEqual(['high', null]);
    registry.remove('abcdef01');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  elsewhere('refuses a folder that is a link, is open to others or belongs to another account', () => {
    const base = folder();
    fs.mkdirSync(path.join(base, 'real'), { mode: 0o700 });
    fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link'));
    fs.mkdirSync(path.join(base, 'open'));
    fs.chmodSync(path.join(base, 'open'), 0o755);
    fs.writeFileSync(path.join(base, 'file'), '');
    for (const name of ['link', 'open', 'file']) expect(() => openRegistry({ uid, dir: path.join(base, name) }), name).toThrow(/only this account can use/);
    expect(() => openRegistry({ uid: uid + 1, dir: path.join(base, 'real') })).toThrow(/only this account can use/);
    expect(openRegistry({ uid, dir: path.join(base, 'real') }).read()).toEqual({ tasks: [], ignored: [] });
  });

  elsewhere('ignores a broken or foreign file and names it, and follows no link', () => {
    const { dir, registry } = here();
    registry.write(blank());
    const put = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
    put('00000001.json', '{"v":1,');
    put('00000002.json', JSON.stringify(blank()));
    put('notes and\nmore.txt', 'x');
    // a link to what would be a task, and a pipe that nobody writes into
    const outside = path.join(folder(), 'task.json');
    fs.writeFileSync(outside, JSON.stringify(blank({ id: '00000003' })));
    fs.symlinkSync(outside, path.join(dir, '00000003.json'));
    spawnSync('mkfifo', [path.join(dir, '00000004.json')]);
    const { tasks, ignored } = registry.read();
    expect(tasks).toEqual([blank()]);
    expect(ignored.sort()).toEqual(['00000001.json', '00000002.json', '00000003.json', '00000004.json', 'notes?and?more.txt']);
  });

  it('takes only what a task looks like: a group number of 1 or less would mean every process', () => {
    expect(isTask(blank())).toBe(true);
    const bad = [
      { groups: [[1, null]] },
      { groups: [[-5, 1]] },
      { groups: [[0, 1]] },
      { groups: [[2.5, 1]] },
      { sessions: 'x' },
      { name: '/home/user' },
      { name: 'a\u001b[2J' },
      { priority: 'top' },
      { beat: null },
      { held: 'x' },
      { v: 2 },
      { id: '../../x' },
    ];
    for (const o of bad) expect(isTask({ ...blank(), ...o }), JSON.stringify(o)).toBe(false);
    expect([null, 5, [], {}].map((x) => isTask(x))).toEqual([false, false, false, false]);
  });

  /** What is sent to whom when somebody looks at this one task. */
  const seenBy = (t: Task, list: Process[], times = TIMES) => {
    const { dir, registry } = here();
    registry.write(t);
    const sent: [number, NodeJS.Signals | 0][] = [];
    const content = Object.fromEntries(list.map((p) => [`/proc/${p.pid}/stat`, `${p.pid} (x) ${p.state} ${p.ppid} ${p.pgid} ${p.sid} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${p.start} 0`]));
    const { tasks } = look(files({ kill: (pid, signal) => sent.push([pid, signal]) }, content), registry, 1e6, times);
    return { sent, tasks: tasks.length, left: fs.readdirSync(dir).length };
  };
  const me = proc(50, { start: 500 });
  const held = blank({ state: 'held', held: 1e6 - 5000, groups: [[100, 1000], [102, 1020]], holder: [60, 600] }); // prettier-ignore

  it('lets go of a held task whose `run` has ended, however it ended, and forgets it', () => {
    const go = { sent: [[-100, 'SIGCONT'], [-102, 'SIGCONT']], tasks: 0, left: 0 }; // prettier-ignore
    expect(seenBy(held, [me, proc(100), proc(102)])).toEqual(go);
    // its number belongs to another program by now, or it has ended and nobody has asked for its result yet
    expect(seenBy(held, [me, proc(60, { start: 9 }), proc(100), proc(102)])).toEqual(go);
    expect(seenBy(held, [me, proc(60, { state: 'Z' }), proc(100), proc(102)])).toEqual(go);
    expect(seenBy(held, [me, proc(60), proc(100), proc(102)])).toEqual({ sent: [], tasks: 1, left: 1 });
  });

  it('leaves a group alone whose number was given away', () => {
    expect(seenBy(held, [me, proc(100, { start: 7 }), proc(102)]).sent).toEqual([[-102, 'SIGCONT']]);
  });

  it('lets go of a task that a stopped `run` has held for too long, and keeps it in the registry', () => {
    const long = { ...held, held: 1e6 - TIMES.hold - TIMES.slice - 1 };
    expect(seenBy(long, [me, proc(60), proc(100), proc(102)])).toMatchObject({ tasks: 1, sent: [[-100, 'SIGCONT'], [-102, 'SIGCONT']] }); // prettier-ignore
  });

  it('declares nobody dead when the system does not list the processes', () => {
    expect(seenBy(held, [proc(100)])).toEqual({ sent: [], tasks: 1, left: 1 });
  });
});

describe('machine power: `power manage`', () => {
  const rules = [
    { name: 'walk', priority: 'critical', folders: ['/work/loco*', '/scratch/loco'] },
    { name: 'lanes', priority: 'low', folders: ['/work/co-*', '/work'] },
  ] as const;
  const text = JSON.stringify(rules);

  it('reads the rules and refuses what it does not understand', () => {
    expect(parseRules(text)).toEqual(rules);
    const bad: [string, RegExp][] = [
      ['no json', /JSON list/],
      ['[]', /JSON list/],
      ['[{"name":"a/b","priority":"low","folders":["/x"]}]', /rule 1: its name/],
      ['[{"name":"a","priority":"most","folders":["/x"]}]', /its priority/],
      ['[{"name":"a","priority":"low","folders":["x"]}]', /its folders are full paths/],
      ['[{"name":"a","priority":"low","folders":["/"]}]', /its folders/],
      ['[{"name":"a","priority":"low","folders":["/*"]}]', /its folders/],
      ['[{"name":"a","priority":"low","folders":["/x*/y"]}]', /its folders/],
      ['[{"name":"a","priority":"low","folders":["/x"],"pausable":true}]', /its fields/],
    ];
    for (const [t, why] of bad) expect(() => parseRules(t), t).toThrow(why);
  });

  it('finds whole sessions by the folder; the first rule counts for a process, the more important one for a session', () => {
    const cwd: Record<number, string> = { 10: '/work/loco-2/x', 11: '/work/co-a', 12: '/work/co-a', 13: '/workshop', 14: '/scratch/loco', 15: '/work/co-b', 16: '/work/co-c', 17: '/work/loco' };
    const list = [proc(10), proc(11), proc(12, { sid: 10 }), proc(13), proc(14), proc(15), proc(16), proc(17, { sid: 11 }), proc(18, { sid: 11 })];
    const content = Object.fromEntries(list.map((p) => [`/proc/${p.pid}/status`, `Uid:\t${p.pid === 15 ? '2000\t2000' : '1000\t1000'}\n`]));
    const system = files(
      {
        link: (p) => {
          const dir = cwd[Number(p.split('/')[2])];
          if (!dir) throw new Error('not readable');
          return dir;
        },
      },
      content,
    );
    // 16 is the session of the caller, 15 of another account
    expect(familiesOf(system, list, parseRules(text), new Set([16])).map(pids)).toEqual([[10, 11, 12, 14, 17, 18], []]);
    expect(familiesOf(system, [proc(11), proc(16)], parseRules(text), new Set()).map(pids)).toEqual([[], [11, 16]]);
  });

  it('gives the shares while it runs, counts for the turn of others, holds nothing, and gives everything back', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const [walk, lane, other, foreign, caller] = [
      world.add({ cwd: '/work/loco', wants: 3 }),
      world.add({ cwd: '/work/co-a', wants: 4 }),
      world.add({ cwd: '/home', wants: 2 }),
      world.add({ cwd: '/work/co-a', uid: 2000 }),
      world.procs.get(40)!,
    ];
    caller.cwd = '/work/co-a';
    const code = manage({ rules: file, minutes: 1 }, deps);
    await pass(world, 20);
    expect([walk, lane, other, foreign, caller].map((p) => [p.nice, p.oom])).toEqual([[0, 0], [19, 500], [0, 0], [0, 0], [0, 0]]); // prettier-ignore
    const [a, b] = [registry.read().tasks.find((t) => t.name === 'walk')!, registry.read().tasks.find((t) => t.name === 'lanes')!];
    expect([a.sessions, b.sessions]).toEqual([[[walk!.pid, walk!.start]], [[lane!.pid, lane!.start]]]);
    // two of the three cores that it wants: a normal task waits for it, and the lanes are not held, since nobody said that they may be
    expect(a.gets).toBeGreaterThan(1.8);
    expect(a.short).not.toBeNull();
    const s = await Promise.race([status({ rules: null }, deps), pass(world, 5).then(() => null)]);
    expect(s!.tasks.map((t) => [t.name, t.does, t.sessions])).toEqual([['walk', 'run', [walk!.pid]], ['lanes', 'run', [lane!.pid]]]); // prettier-ignore
    const second = manage({ rules: file, minutes: 1 }, deps).catch((e: Error) => e.message);
    await pass(world, 1);
    expect(await second).toBe('another "power manage" runs already');
    await pass(world, 40);
    expect(await code).toBe(0);
    expect([walk, lane].map((p) => [p!.nice, p!.oom])).toEqual([[0, 0], [0, 0]]); // prettier-ignore
    expect([world.signals, registry.read().tasks]).toEqual([[], []]);
  });

  it('runs once, also when two are started together', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a', wants: 4 });
    const start = (to: typeof registry) => manage({ rules: file, minutes: 1 }, { ...deps, registry: to }).catch((e: Error) => e.message);
    // the second one starts when the first has looked and has not written yet
    let second: Promise<number | string> | null = null;
    const write = (t: Task) => {
      second ??= start(registry);
      registry.write(t);
    };
    const first = start({ ...registry, write });
    await pass(world, 5);
    expect([lane.nice, new Set(registry.read().tasks.map((t) => t.name)).size, registry.read().tasks.length]).toEqual([19, 2, 2]);
    await pass(world, 60);
    expect([await first, await second].sort()).toEqual([0, 'another "power manage" runs already']);
    expect([lane.nice, registry.read().tasks]).toEqual([0, []]);
  });

  it('goes on in one of two that see each other, instead of ending in both', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a', wants: 4 });
    const start = (to: typeof registry) => manage({ rules: file, minutes: 1 }, { ...deps, registry: to }).catch((e: Error) => e.message);
    // both have looked, then both write, then both look: the second one takes its claims back only when the first has seen them
    let [second, met]: [Promise<number | string> | null, boolean] = [null, false];
    const late: string[] = [];
    const first = start({
      ...registry,
      write: (t: Task) => {
        second ??= start({
          ...registry,
          write: (own: Task) => {
            registry.write(own);
            if (!met) registry.write(t);
          },
          remove: (id: string) => (met ? registry.remove(id) : void late.push(id)),
        });
        registry.write(t);
      },
      remove: (id: string) => {
        met = true;
        for (const x of [...late.splice(0), id]) registry.remove(x);
      },
    });
    expect(met).toBe(true);
    await pass(world, 5);
    expect([lane.nice, registry.read().tasks.length]).toEqual([19, 2]);
    await pass(world, 60);
    expect([await first, await second].sort()).toEqual([0, 'another "power manage" runs already']);
    expect([lane.nice, registry.read().tasks]).toEqual([0, []]);
  });

  it('leaves a command of `power run` to that one, also in a folder of a rule', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const [taken, lane] = [world.add({ cwd: '/work/co-a' }), world.add({ cwd: '/work/co-a' })];
    registry.write({ ...EMPTY, kind: 'run', name: 'build', priority: 'high', holder: [40, world.procs.get(40)!.start], sessions: [[taken.pid, taken.start]] } as unknown as Task);
    const code = manage({ rules: file, minutes: 0.1 }, deps);
    await pass(world, 4);
    expect([taken.nice, lane.nice]).toEqual([0, 19]);
    await pass(world, 4);
    expect(await code).toBe(0);
  });

  it('gives the shares of a `manage` back that was killed, at the next power command', async () => {
    const { world, deps, registry } = simulated();
    const lane = world.add({ cwd: '/work/co-a', wants: 1, nice: 19, oom: 500 });
    registry.write({ ...JSON.parse(JSON.stringify(EMPTY)), name: 'lanes', priority: 'low', holder: [77, 1], sessions: [[lane.pid, lane.start]] } as Task);
    const s = status({ rules: null }, deps);
    await pass(world, 3);
    expect((await s).tasks).toEqual([]);
    expect([lane.nice, lane.oom]).toEqual([0, 0]);
  });

  it('shows with status --rules what it would do, and changes nothing', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a', wants: 1 });
    const s = status({ rules: file }, deps);
    await pass(world, 3);
    const { tasks } = await s;
    expect(tasks.map((t) => [t.name, t.preview, t.share.nice, t.sessions])).toEqual([['walk', true, 0, []], ['lanes', true, 19, [lane.pid]]]); // prettier-ignore
    expect([lane.nice, registry.read().tasks]).toEqual([0, []]);
    expect(format(await s)).toMatch(/low +lanes +[0-9a-f]{8} +found +gets 0\.\d cores/);
  });

  it('says that it reads the folders on Linux only', async () => {
    await expect(manage({ rules: 'x', minutes: 1 }, { system: files({ platform: 'darwin' }), registry: openRegistry({ uid, dir: path.join(folder(), 'r') }) })).rejects.toThrow(/on Linux only/);
  });
});
/** The file of a rule, before its name, priority and sessions. */
const EMPTY = {
  ...{ v: 1, id: '0000abcd', kind: 'rule', as: null, state: 'running', since: 1, beat: 1, started: 0, asked: null, used: 0, pausable: false, gets: 0, misses: 0, wants: 0 },
  ...{ short: null, held: null, freed: null, calm: null, groups: [], note: null },
};

describe('machine power: the command line', () => {
  it('knows its options and refuses the rest', () => {
    expect(parseArgs(['run', '--priority', 'low', '--', 'npm', 'test', '--', '--x'])).toEqual({
      ...{ mode: 'run', priority: 'low', name: 'npm', memory: null, pausable: false, wait: 30 },
      command: ['npm', 'test', '--', '--x'],
    });
    expect(parseArgs(['run', '--name', 'my build', '--memory', '2.5', '--pausable', '--wait', '5', '--priority', 'high', '--', 'x'])).toMatchObject({
      name: 'my build',
      memory: 2.5,
      pausable: true,
      wait: 5,
    });
    expect(parseArgs(['status', '--json'])).toEqual({ mode: 'status', rules: null, json: true });
    expect(parseArgs(['set', 'build', 'low'])).toEqual({ mode: 'set', task: 'build', priority: 'low' });
    expect(parseArgs(['manage', '--rules', 'r.json', '--for', '90'])).toEqual({ mode: 'manage', rules: 'r.json', minutes: 90 });
    const bad = [
      '',
      'stop',
      'run',
      'run --priority low',
      'run --priority low --',
      'run -- x',
      'run --priority top -- x',
      'run --priority low x',
      'run --priority low --wait 0 -- x',
      'run --priority low --memory lots -- x',
    ];
    const more = [
      'run --priority low --name a/b -- x',
      'run --priority low --priority low -- x',
      'run --priority',
      'status --watch',
      'set build',
      'set build top',
      'manage',
      'manage --rules r --for x',
      'status x',
    ];
    for (const line of [...bad, ...more]) expect(() => parseArgs(line.split(' ').filter(Boolean)), line).toThrow();
  });

  it('names a command by its file, never by its folder or its arguments', () => {
    const name = (cmd: string) => (parseArgs(['run', '--priority', 'low', '--', cmd, '--key=secret']) as { name: string }).name;
    expect(['/home/user/bin/tool', './run.sh', '-odd', '/x/$(id)', '***'].map(name)).toEqual(['tool', 'run.sh', 'odd', 'id', 'command']);
  });

  it('prints the usage and ends with 2', () => {
    const r = spawnSync(process.execPath, ['scripts/power.mjs', 'stop'], { encoding: 'utf8' });
    expect([r.status, r.stdout]).toEqual([2, '']);
    expect(r.stderr).toMatch(/^unknown command "stop"\.\nUse: npm run -s power/);
  });
});

/**
 * Real programs. The figures of the machine come from a file here, so that these tests say the same on an idle and on a busy
 * machine; the processes, the signals and the registry (in a folder of the test) are real. Whoever is waited for gets a
 * deadline, never a fixed pause.
 */
describe('machine power: with real programs', () => {
  const LIB = pathToFileURL(path.resolve('scripts/lib/machine-power.mjs')).href;
  const started: ChildProcess[] = [];
  let tmp = '';
  let env: NodeJS.ProcessEnv = {};
  beforeEach(() => {
    // what a class below normal starts takes it over, and GitHub's runner has one: these tests begin with the normal class
    if (process.platform === 'win32') os.setPriority(0);
    tmp = folder();
    env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
    delete env.FAE_POWER_WORKERS;
    delete env.VITEST_MAX_WORKERS;
  });
  afterEach(() => {
    // only what this test started, by the numbers that it was given
    for (const c of started.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  });
  const until = async <T>(what: string, get: () => T | null | undefined | false): Promise<T> => {
    for (const end = Date.now() + 60_000; ; await sleep(20)) {
      const x = get();
      if (x) return x;
      if (Date.now() > end) throw new Error(`waited 60 s for: ${what}`);
    }
  };
  /** `power` with quick looks and with a machine that has 9 GB of memory free, or 1 GB once the file `full` exists. */
  const DRIVER = `const [{ main, TIMES }, fs] = [await import(${JSON.stringify(LIB)}), await import('node:fs')];
    const read = async ({ ms }) => {
      await new Promise((done) => setTimeout(done, ms));
      const memory = { total: 16e9, available: fs.existsSync(process.env.TMPDIR + '/full') ? 1e9 : 9.9e9, swapUsed: 0, pressure: null };
      return { at: '', platform: '', cores: 4, cpu: 0.1, load: [0, 0, 0], memory, disk: null, programs: null };
    };
    const times = { ...TIMES, tick: 50, stale: 60000, settle: 0, step: 0, calm: 100, list: 500 };
    process.exit(await main(process.argv.slice(1), { read, times }));`;
  const power = (...args: string[]) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', DRIVER, '--', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    started.push(child);
    let out = '';
    child.stdout!.on('data', (d) => (out += d));
    const code = new Promise<number | string>((done) => child.on('exit', (c, s) => done(c ?? s!)));
    return { child, code, out: () => out };
  };
  const registry = () => openRegistry({ uid, dir: path.join(tmp, uid < 0 ? 'fae-power' : `fae-power-${uid}`) });
  /** The states of a group's processes. One that waits for a stopped child in the kernel (vfork) is not T itself: it stands still too. */
  const states = (pgid: number) => processes(SYSTEM).flatMap((p) => (p.pgid === pgid && p.state !== 'Z' ? [p.state] : []));
  const stopped = (pgid: number) => states(pgid).includes('T') && states(pgid).every((s) => 'TDU'.includes(s));
  /** A pausable command that says when it is asked to end (and ends by itself, should a test fail), beside a critical task that this test pretends to look after. */
  const held = async () => {
    const run = power('run', '--priority', 'low', '--name', 'side', '--pausable', '--', 'sh', '-c', 'trap "echo asked; exit 5" TERM; echo up; i=0; while [ $((i+=1)) -lt 2000 ]; do sleep 0.05; done');
    await until('the command', () => run.out().includes('up') && registry().read().tasks[0]?.state === 'running');
    const me = processes(SYSTEM).find((p) => p.pid === process.pid)!;
    registry().write({ ...EMPTY, id: '00000001', name: 'walk', priority: 'critical', holder: [me.pid, me.start], beat: Date.now(), sessions: [] } as unknown as Task);
    fs.writeFileSync(path.join(tmp, 'full'), '');
    const pid = await until(
      'the hold',
      () =>
        registry()
          .read()
          .tasks.find((t) => t.name === 'side')?.groups[0]?.[0],
    );
    await until('the stopped command', () => stopped(pid));
    return { run, pid };
  };

  it('passes on the exit code and every byte of the output, and adds nothing', () => {
    const script = 'process.stdout.write("out\\u0000\\n"); process.stderr.write("err"); process.exit(7)';
    const r = spawnSync(process.execPath, ['scripts/power.mjs', 'run', '--priority', 'critical', '--', process.execPath, '-e', script], { encoding: 'utf8', env });
    expect([r.status, r.stdout, r.stderr]).toEqual([7, 'out\u0000\n', 'err']);
    const none = spawnSync(process.execPath, ['scripts/power.mjs', 'run', '--priority', 'critical', '--', path.join(tmp, 'no-such-tool')], { encoding: 'utf8', env });
    expect([none.status, none.stdout, none.stderr]).toEqual([127, '', 'power: cannot start "no-such-tool" (ENOENT)\n']);
  });

  elsewhere('tells a command that a signal ended by its number, as a shell does', () => {
    const killed = spawnSync(process.execPath, ['scripts/power.mjs', 'run', '--priority', 'critical', '--', 'sh', '-c', 'kill -KILL $$'], { encoding: 'utf8', env });
    expect(killed.status).toBe(137);
  });

  elsewhere('starts the command in a session of its own with its share, and tells its state without a path or a command line', async () => {
    const run = power('run', '--priority', 'low', '--', process.execPath, '-e', 'setTimeout(() => {}, 90000)', 'secret-argument');
    const t = await until('the command', () =>
      registry()
        .read()
        .tasks.find((x) => x.state === 'running' && x.sessions.length),
    );
    const pid = t.sessions[0]![0];
    expect(processes(SYSTEM).find((p) => p.pid === pid)).toMatchObject({ pid, pgid: pid, sid: pid });
    if (byAutogroup(SYSTEM)) expect(fs.readFileSync(`/proc/${pid}/autogroup`, 'utf8')).toMatch(/ nice 19\n$/);
    else await until('its nice value', () => os.getPriority(pid) === 19);
    if (process.platform === 'linux') expect(fs.readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8')).toBe('500\n');
    const told = power('status', '--json');
    expect(await told.code).toBe(0);
    const text = told.out() + fs.readFileSync(path.join(tmp, `fae-power-${uid}`, `${t.id}.json`), 'utf8');
    expect((JSON.parse(told.out()) as { tasks: unknown[] }).tasks).toEqual([expect.objectContaining({ name: 'node', priority: 'low', state: 'running', sessions: [pid] })]);
    for (const word of ['secret', os.homedir(), os.userInfo().username, process.cwd(), tmp]) expect(text).not.toContain(word);
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(143);
    expect(registry().read().tasks).toEqual([]);
  });

  elsewhere('brings SIGTERM to a held command, which goes on, ends in its own way, and is asked once', async () => {
    const { run, pid } = await held();
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
    expect(run.out()).toBe('up\nasked\n');
    expect(states(pid)).toEqual([]);
  });

  elsewhere('lets a held command go on when its holder is killed with SIGKILL, though no other power command runs', async () => {
    const { run, pid } = await held();
    run.child.kill('SIGKILL');
    expect(await run.code).toBe('SIGKILL');
    try {
      await until('the command to go on', () => states(pid).length && !states(pid).includes('T'));
      // the next power command, whichever it is, forgets the task
      expect(await power('set', 'side', 'low').code).toBe(2);
      expect(
        registry()
          .read()
          .tasks.map((t) => t.name),
      ).toEqual(['walk']);
    } finally {
      process.kill(-pid, 'SIGKILL');
    }
  });

  elsewhere('lets a held command go on when there is room again', async () => {
    const { run, pid } = await held();
    fs.rmSync(path.join(tmp, 'full'));
    await until('the command to go on', () => states(pid).length && !states(pid).includes('T'));
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
  });

  it('inside another `power run` starts its command at once: that one has waited already', async () => {
    const inner = `import(${JSON.stringify(LIB)}).then((m) => m.main(['run', '--priority', 'low', '--memory', '9999', '--', process.execPath, '-e', 'console.log(process.env.FAE_POWER_WORKERS, process.env.VITEST_MAX_WORKERS); process.exit(4)'])).then((c) => process.exit(c))`;
    const run = power('run', '--priority', 'normal', '--', process.execPath, '-e', inner);
    expect(await run.code).toBe(4);
    expect(run.out()).toBe('2 2\n');
  });

  /** A command with a child of its own; both end with 5 once the file `end` exists. It prints the numbers of both. */
  const FAMILY = `const [fs, { spawn }] = [require('node:fs'), require('node:child_process')];
    if (process.argv[1]) process.stdout.write(process.pid + ' ' + spawn(process.execPath, ['-e', process.argv[1]], { stdio: 'inherit' }).pid);
    setInterval(() => fs.existsSync(process.env.TMPDIR + '/end') && process.exit(5), 50);
    setTimeout(() => process.exit(6), 90000);`;
  const family = async (priority: Priority) => {
    const run = power('run', '--priority', priority, '--name', 'side', '--', process.execPath, '-e', FAMILY, FAMILY);
    const [pid, child] = await until('the command', () => /^(\d+) (\d+)$/.exec(run.out())?.slice(1).map(Number));
    return { run, pid: pid!, child: child! };
  };

  onWindows('passes on every exit code there is, and runs npm', { timeout: 120_000 }, () => {
    const through = (...line: string[]) => spawnSync(process.execPath, ['scripts/power.mjs', 'run', '--priority', 'critical', '--', ...line], { encoding: 'utf8', env });
    for (const code of [1, 259, -1, 3221225786]) {
      const line = ['-e', `process.exit(${code})`];
      expect(through(process.execPath, ...line).status, String(code)).toBe(spawnSync(process.execPath, line).status);
    }
    const npm = through('npm', '--version');
    expect([npm.status, npm.stderr]).toEqual([0, '']);
    expect(npm.stdout).toMatch(/^\d+\.\d+\.\d+\s*$/);
  });

  onWindows('passes every argument through a batch file, or refuses it', { timeout: 60_000 }, () => {
    fs.writeFileSync(path.join(tmp, 'args.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    fs.writeFileSync(path.join(tmp, 'my args.cmd'), `@"${process.execPath}" "%~dp0args.cjs" %*\r\n@exit /b 9\r\n`);
    const through = (...args: string[]) => spawnSync(process.execPath, ['scripts/power.mjs', 'run', '--priority', 'critical', '--', path.join(tmp, 'my args'), ...args], { encoding: 'utf8', env });
    const odd = ['a b', '', 'a&echo x', 'a|b', '<x>', '^', '(x)', '!x!', 'a=b;c,d', "it's", 'żółć', 'C:\\end\\', 'C:\\a b\\\\', '--x=1'];
    const r = through(...odd);
    expect([r.status, JSON.parse(r.stdout)]).toEqual([9, odd]);
    expect([through('%PATH%').status, through('"').status]).toEqual([126, 126]);
  });

  onWindows('gives a class to the command and to what it started, changes it for both, and for nobody else', { timeout: 180_000 }, async () => {
    const stranger = spawn(process.execPath, ['-e', FAMILY], { env, stdio: 'ignore' });
    started.push(stranger);
    const { run, pid, child } = await family('low');
    const classes = () => [pid, child, stranger.pid!].map((p) => os.getPriority(p));
    expect(classes()).toEqual([19, 19, 0]);
    const t = await until('the list of the processes', () =>
      registry()
        .read()
        .tasks.find((x) => x.sessions.length > 1),
    );
    expect(t.sessions.map(([p]) => p)).toEqual(expect.arrayContaining([pid, child]));
    expect(t.used).toBeGreaterThan(1e7);
    const told = power('status', '--json');
    expect(await told.code).toBe(0);
    for (const word of ['spawn', os.homedir(), os.userInfo().username, process.cwd(), tmp]) expect(told.out() + JSON.stringify(t)).not.toContain(word);
    expect(await power('set', 'side', 'critical').code).toBe(0);
    await until('the full share', () => classes().join() === '0,0,0');
    expect(await power('set', 'side', 'normal').code).toBe(0);
    await until('the smaller share', () => classes().join() === '10,10,0');
    fs.writeFileSync(path.join(tmp, 'end'), '');
    expect(await run.code).toBe(5);
    expect(registry().read().tasks).toEqual([]);
  });

  onWindows('forgets a `run` that was ended; the first process of its command ends with it', { timeout: 60_000 }, async () => {
    const { run, pid } = await family('low');
    run.child.kill('SIGKILL');
    await run.code;
    await until('the end of the command', () => {
      try {
        return !process.kill(pid, 0);
      } catch {
        return true;
      }
    });
    expect(await power('set', 'side', 'low').code).toBe(2);
    expect(registry().read().tasks).toEqual([]);
    // what the command had started goes on: it ends by the file
    fs.writeFileSync(path.join(tmp, 'end'), '');
  });

  elsewhere('costs less than one per cent of a core for each task', async () => {
    const run = power('run', '--priority', 'low', '--', process.execPath, '-e', 'setTimeout(() => {}, 90000)');
    const beats = new Set<number>();
    const beat = () => {
      const t = registry().read().tasks[0];
      if (t?.state === 'running' && t.sessions.length) beats.add(t.beat);
      return beats.size;
    };
    const cpu = () => processes(SYSTEM).find((p) => p.pid === run.child.pid)!.cpu;
    await until('the first looks', () => beat() > 3);
    const [cpu0, n0] = [cpu(), beats.size];
    await until('more looks', () => beat() >= n0 + 12);
    const each = (cpu() - cpu0) / (beats.size - n0);
    expect(each / (TIMES.tick / 1000)).toBeLessThan(0.01);
    run.child.kill('SIGTERM');
    await run.code;
  });
});
