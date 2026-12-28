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
  feel,
  format,
  give,
  GIVES,
  groupsOf,
  isTask,
  look,
  main,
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
  timedTool,
  timedSeconds,
  TIMES,
  untouchable,
  windowsCommand,
} from '../scripts/lib/machine-power.mjs';
import type { Look, OwnProcess, Priority, Process, Registry, System, Task } from '../scripts/lib/machine-power.mjs';

const uid = SYSTEM.uid;
/** What needs sessions, signals, modes or links of Linux and macOS; what needs Windows. */
const elsewhere = it.runIf(process.platform !== 'win32');
const onWindows = it.runIf(process.platform === 'win32');
const onMac = it.runIf(process.platform === 'darwin');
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
/** SIGCHLD in a mask of /proc. Its number is 17 on Linux and 20 on macOS, where these tests imitate Linux too. */
const CHILD = (1n << BigInt((os.constants.signals.SIGCHLD ?? 17) - 1)).toString(16).padStart(16, '0');
const NOTHING = CHILD.replace(/./g, '0');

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
  /** it runs with the rights of this account in place of those of the one that started it */
  euid?: number;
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
  /** it has been asked to stop, and will stand still when this is over */
  stopping?: ReturnType<typeof setTimeout>;
  /** it waits inside the kernel, where nothing stops */
  deep?: boolean;
  /** as `script`: it reads from a descriptor what becomes of those it started, and stops itself when one of them was stopped */
  reads?: boolean;
  /** it hears of nothing at this moment, as a shell for an instant when it starts a program */
  blocks?: boolean;
  end?: (code: number | null, signal: NodeJS.Signals | null) => void;
  /** macOS: put into the background by another program, or by itself */
  from?: { outside: boolean; inside: boolean };
}

/**
 * A machine with four cores and 16 GB: Linux with autogroup. Every process leads a session. The processor goes to the
 * processes by the weight of their session's nice value, as the kernel does it. Its time is the fake one of vitest, and the start of
 * a process counts hundredths of a second, as there.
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
  usable = () => this.cores;
  total = 16 * GB;
  disk: Reading['disk'] = null;
  private last = Date.now();
  private next = 1000;
  constructor(public registry: Registry) {
    this.add({ pid: 1, ppid: 0, uid: 0 });
    this.add({ pid: 40, ppid: 1 });
    this.add({ pid: 50, ppid: 40 });
  }
  clock = () => Math.floor(Date.now() / 10);
  add(o: Partial<Sim>): Sim {
    const pid = o.pid ?? ++this.next;
    const p: Sim = {
      pid,
      ppid: 1,
      sid: pid,
      start: this.clock(),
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
    return this.total - this.taken - [...this.procs.values()].reduce((sum, p) => sum + p.memory, 0);
  }
  read = async ({ ms }: { ms: number }): Promise<Reading> => {
    await sleep(ms);
    this.step();
    const cpu = [...this.procs.values()].reduce((sum, p) => sum + p.got, 0) / this.cores;
    const memory = { total: this.total, available: this.free, swapUsed: 0, pressure: null };
    return { at: new Date().toISOString(), platform: 'linux', cores: this.cores, cpu, load: [0, 0, 0], memory, disk: this.disk, programs: null, verdict: { level: 'room', reasons: [] } };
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
    const [, by] = /^\/proc\/(\d+)\/fdinfo\/5$/.exec(name) ?? [];
    if (by && this.at(by).reads) return `pos:\t0\nflags:\t02004002\nmnt_id:\t15\nino:\t60\nsigmask:\t${CHILD}\n`;
    const [, pid, what, tid] = /^\/proc\/(\d+)\/(\w+)(?:\/(\d+)\/schedstat)?$/.exec(name) ?? [];
    if (!pid) throw new Error(`no ${name}`);
    const p = this.at(pid);
    const threads = Math.max(1, Math.ceil(p.wants));
    if (tid) return `${Math.round((p.ran * 1e9) / threads)} ${Math.round((p.waited * 1e9) / threads)} 1\n`;
    if (what === 'stat') return `${p.pid} (a (b) c) ${p.stopped ? 'T' : p.deep ? 'D' : 'R'} ${p.ppid} ${p.sid} ${p.sid} 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${p.start} 0 0\n`;
    if (what === 'status') {
      const other = p.euid ?? p.uid;
      return `Name:\ta\nUid:\t${p.uid}\t${other}\t${other}\t${other}\nRssAnon:\t${Math.round(p.memory / 1024)} kB\nRssFile:\t999 kB\nRssShmem:\t0 kB\nSigPnd:\t${NOTHING}\nShdPnd:\t${NOTHING}\nSigBlk:\t${p.reads || p.blocks ? CHILD : NOTHING}\n`;
    }
    if (what === 'autogroup') return `/autogroup-${p.sid} nice ${p.nice}\n`;
    if (what === 'oom_score_adj') return `${p.oom}\n`;
    throw new Error(`no ${name}`);
  };
  list = (dir: string) => {
    if (dir === '/proc') return ['self', 'locks', ...[...this.procs.keys()].map(String)];
    if (dir.endsWith('/fdinfo')) return ['0', '5'];
    const p = this.at(/^\/proc\/(\d+)\/task$/.exec(dir)![1]!);
    return Array.from({ length: Math.max(1, Math.ceil(p.wants)) }, (_, i) => String(p.pid * 100 + i));
  };
  link = (name: string) => this.at(/^\/proc\/(\d+)\/cwd$/.exec(name)![1]!).cwd;
  tool = () => null;
  write = (name: string, text: string) => {
    const [, pid, what] = /^\/proc\/(\d+)\/(autogroup|oom_score_adj)$/.exec(name)!;
    const p = this.at(pid!);
    if ((p.euid ?? p.uid) !== this.uid) throw Object.assign(new Error('not yours'), { code: 'EACCES' });
    p[what === 'autogroup' ? 'nice' : 'oom'] = Number(text);
    // with another share it gets to it sooner or later
    if (p.stopping) this.stopSoon(p);
  };
  getNice = (_id: number) => 0;
  setNice = (_id: number, _nice: number): void => {
    throw new Error('with autogroup nobody sets a nice value');
  };
  /** milliseconds until a process that was asked to stop stands still: it needs the processor for that */
  lag = 0;
  /** nobody has a core for itself: with a smaller share that takes longer */
  full = false;
  private stopSoon(p: Sim) {
    clearTimeout(p.stopping);
    p.stopping = setTimeout(() => this.stop(p), this.lag * (this.full ? 1.25 ** p.nice : 1));
  }
  private stop(p: Sim) {
    [p.stopped, p.stopping] = [true, undefined];
  }
  private goOn(p: Sim) {
    clearTimeout(p.stopping);
    [p.stopped, p.stopping] = [false, undefined];
  }
  /** who hears a signal: one process, or the group of that number */
  hearers = (pid: number) => [...this.procs.values()].filter((p) => (pid > 0 ? p.pid === pid : p.sid === -pid));
  kill = (pid: number, signal: NodeJS.Signals | 0) => {
    if (signal === 0) return;
    this.signals.push([pid, signal]);
    const all = this.hearers(pid);
    if (!all.length) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    for (const p of all) {
      if (signal === 'SIGCONT') this.goOn(p);
      else if (signal !== 'SIGSTOP') this.quit(p, null, signal);
      else if (p.deep) continue;
      else if (!this.lag) this.stop(p);
      else if (!p.stopping) this.stopSoon(p);
    }
  };
  /** what the next started commands are like, by their name */
  commands = new Map<string, Partial<Sim>>();
  spawned: { name: string; pid: number; env: NodeJS.ProcessEnv; detached?: boolean }[] = [];
  /** what the guard of a held command would let go now, and what it is told to do by the shell */
  guard: number[] = [];
  line = '';
  exists = (_path: string) => true;
  ask = (_script: string): Promise<string | null> => Promise.reject(new Error('there is no PowerShell here'));
  spawn = (cmd: string, args: string[], options: { env?: NodeJS.ProcessEnv; detached?: boolean; stdio?: unknown }): ChildProcess => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    if (cmd === '/bin/sh') {
      // GUARD: at the end of its input it lets the groups of the last line go
      this.line = args[1]!;
      const stdin = new EventEmitter() as EventEmitter & Record<string, unknown>;
      stdin.write = (line: string, done?: () => void) => {
        this.guard = line.trim().split(' ').filter(Boolean).map(Number);
        done?.();
      };
      stdin.end = (line?: string) => {
        if (line !== undefined) (stdin.write as (line: string) => void)(line);
        this.guard.splice(0).forEach((g) => this.hearers(g).length && this.kill(g, 'SIGCONT'));
      };
      child.stdin = stdin;
      child.unref = () => child;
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

/** What the kernel of macOS lets a program in the background have, as a nice value: next to nothing beside the others. */
const BEHIND = 60;
/** The same machine with macOS: no shares, but a background that children take over, and tools that cost processor time. */
class MacWorld extends World {
  override platform = 'darwin';
  /** every tool that was started, with its time and its arguments */
  tools: [number, string, string[]][] = [];
  paid = 0;
  /** taskpolicy says that it is done, but nothing changes */
  deaf = false;
  /** what happens just before taskpolicy puts a process into the background (-b) or takes it out (-B) */
  before = (_how: string, _pid: number): unknown => null;
  spent = () => this.paid;
  // seconds there
  override clock = () => Math.floor(Date.now() / 1000);
  override file = (name: string): string => {
    throw new Error(`no ${name} on a Mac`);
  };
  override list = (dir: string): string[] => {
    throw new Error(`no ${dir} on a Mac`);
  };
  override setNice = (_pid: number, _nice: number): void => {
    throw new Error('a nice value never comes down again there');
  };
  override add(o: Partial<Sim>): Sim {
    const parent = this.procs.get(o.ppid ?? 1);
    return this.settle(super.add({ from: { outside: false, inside: false, ...parent?.from }, ...o }));
  }
  /** Gives a process the priority that its two marks mean. */
  settle(p: Sim) {
    p.nice = p.from!.outside || p.from!.inside ? BEHIND : 0;
    return p;
  }
  /** One busy thread that does not get its core sinks as low as the background; with more threads one is always idle. */
  pri = (p: Sim) => (p.nice === BEHIND ? 4 : p.wants === 1 && p.got < 0.9 && p.ran > 1 ? 2 : 31);
  names = (...ps: (Sim | null | undefined)[]) => ps.map((p) => (p!.nice === BEHIND ? 'behind' : 'front')).join(' ');
  override tool = ((cmd: string, args: string[]): string | null => {
    this.tools.push([Date.now(), cmd, args]);
    this.paid += cmd === '/bin/ps' ? 0.03 : 0.003;
    this.step();
    if (cmd === '/usr/sbin/taskpolicy') {
      const [how, p, id] = args;
      this.before(how!, Number(id));
      const sim = this.procs.get(Number(id));
      if (p !== '-p' || args.length !== 3 || !['-b', '-B'].includes(how!)) throw new Error(`taskpolicy does not know ${args.join(' ')}`);
      if (!sim || (sim.uid !== this.uid && this.uid !== 0)) return null;
      // from outside only the mark from outside
      if (!this.deaf) sim.from = { ...sim.from!, outside: how === '-b' };
      this.settle(sim);
      return '';
    }
    if (cmd !== '/bin/ps') throw new Error(`there is no ${cmd} here`);
    const state = (p: Sim) => (p.stopped ? 'T' : p.wants ? 'R' : 'S');
    if (args[0] === '-Ao' && args[1] === 'pid=,ppid=,pgid=,uid=,rss=,pri=,state=,time=,lstart=')
      return [...this.procs.values()]
        .map((p) => {
          // Thu, 01 Jan 1970 02:46:40 GMT -> Thu Jan  1 02:46:40 1970
          const [day, date, month, year, time] = new Date(p.start * 1000).toUTCString().replace(',', '').split(' ');
          const cpu = `${Math.floor(p.ran / 60)}:${(p.ran % 60).toFixed(2).padStart(5, '0')}`;
          return `${p.pid} ${p.ppid} ${p.sid} ${p.uid} ${Math.round(p.memory / 1024)} ${this.pri(p)} ${state(p)}s ${cpu} ${day} ${month} ${String(Number(date)).padStart(2)} ${time} ${year}\n`;
        })
        .join('');
    const pids = /^-o pid=,state= -M -p ([\d,]+)$/.exec(args.join(' '))![1]!.split(',').map(Number);
    const threads = pids
      .flatMap((pid) => this.procs.get(pid) ?? [])
      .flatMap((p) => [...Array.from({ length: p.wants }, () => state(p)), 'S'].map((s) => `${p.pid} ${s}    me ${p.pid} ?? 0.0 ${s} 31T\n`));
    return threads.length ? `      USER   PID   TT   %CPU STAT PRI\n${threads.join('')}` : null;
  }) as () => null;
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
/** Lets the simulated time pass until it is so, a minute at most. */
async function when(so: () => unknown) {
  for (let i = 0; !so(); i++) {
    if (i === 1200) throw new Error('waited a minute');
    await vi.advanceTimersByTimeAsync(50);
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

/** What Node 22 throws when the system refuses a nice value: the name of the error stands inside `info`. */
const refused = () =>
  Object.assign(new Error('A system error occurred: uv_os_setpriority returned EACCES (permission denied)'), {
    code: 'ERR_SYSTEM_ERROR',
    info: { errno: -13, code: 'EACCES', message: 'permission denied', syscall: 'uv_os_setpriority' },
  });
/** The same machine without autogroup, where an account without rights only ever raises a nice value. `may` says who may lower one, by its process. */
const withoutAutogroup = (world: World, may: (pid: number) => boolean = () => false) => {
  const { file } = world;
  world.file = (name) => (name.endsWith('/sched_autogroup_enabled') ? '0\n' : file(name));
  // the number of a process or of one of its threads
  const of = (id: number) => world.procs.get(id) ?? world.procs.get(Math.floor(id / 100))!;
  world.getNice = (id) => of(id).nice;
  world.setNice = (id, nice) => {
    if (nice < of(id).nice && !may(of(id).pid)) throw refused();
    of(id).nice = nice;
  };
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
    expect(await code).toBe('17 GB of memory never fit: there are 16 GB in all, and 1.5 GB have to stay free');
    expect(registry.read().tasks).toEqual([]);
  });

  it('refuses also what would not leave the last reserve, and names the reserve while it waits', async () => {
    const { deps, world, said } = simulated();
    const never = run(command('build', 'high', { memory: 14.6 }), deps).catch((e: Error) => e.message);
    await pass(world, 3);
    expect(await never).toBe('14.6 GB of memory never fit: there are 16 GB in all, and 1.5 GB have to stay free');
    // 13 GB are free
    const code = run(command('build', 'critical', { memory: 12, wait: 0.1 }), deps);
    await pass(world, 10);
    expect([await code, said[0]]).toEqual([3, '"build" (critical) waits: asks for 12 GB, 13 GB of memory is free, and 1.5 GB have to stay free']);
  });

  it('tells the others how much of the memory that a task asked for it uses by now', async () => {
    const { world, deps, by, registry } = simulated();
    world.commands.set('big', { wants: 1, memory: 9 * GB, grows: 9 * GB });
    world.commands.set('small', { wants: 1, work: 1 });
    const big = run(command('big', 'normal', { memory: 10 }), deps);
    await pass(world, 10);
    expect(registry.read().tasks[0]!.used).toBe(9 * GB);
    // 4 GB are free, and 1 GB is still to come
    const small = run(command('small', 'normal', { memory: 1 }), deps);
    await pass(world, 15);
    expect(await small).toBe(0);
    world.quit(by('big')!, 0, null);
    await pass(world, 1);
    expect(await big).toBe(0);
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

  it('follows a machine that changes while tasks run; a command keeps the workers that it began with', async () => {
    const { world, deps, by, said } = simulated();
    world.commands.set('side', { wants: 2 });
    world.commands.set('walk', { wants: 1 });
    const codes = [run(command('walk', 'critical'), deps), run(command('side', 'low', { pausable: true }), deps)];
    await pass(world, 15);
    const workers = () => world.spawned.map((s) => `${s.name} ${s.env.FAE_POWER_WORKERS}`);
    expect(workers()).toEqual(['walk 4', 'side 1']);
    // the memory limit of a container is lowered below what is in use, and raised again
    world.total = 4 * GB;
    await pass(world, 3);
    expect([by('side')!.stopped, by('walk')!.stopped]).toEqual([true, false]);
    world.total = 16 * GB;
    await pass(world, 15);
    expect(by('side')!.stopped).toBe(false);
    // the disk fills up
    world.disk = { used: 99 * GB, free: GB };
    world.commands.set('a', { wants: 1 });
    codes.push(run(command('a', 'normal'), deps));
    await pass(world, 10);
    expect([by('a'), said.at(-1)]).toEqual([undefined, '"a" (normal) waits: 1 GB of disk free']);
    // it has room again, and there are more cores
    [world.disk, world.cores] = [{ used: 50 * GB, free: 50 * GB }, 8];
    await pass(world, 5);
    expect(workers()).toEqual(['walk 4', 'side 1', 'a 4']);
    // two of the cores are left: what is less important gives way, and nobody else begins
    world.cores = 2;
    by('walk')!.wants = 2;
    await pass(world, 10);
    world.commands.set('b', { wants: 1 });
    codes.push(run(command('b', 'normal'), deps));
    await pass(world, 15);
    expect([by('walk')!.got > 1.8, by('side')!.stopped || by('side')!.got < 0.1, by('b')]).toEqual([true, true, undefined]);
    world.cores = 8;
    await pass(world, 30);
    expect([by('walk')!.got, by('side')!.got, by('b')!.got]).toEqual([2, 2, 1]);
    // the processor becomes slower: the same work wants more of it
    world.cores = 4;
    by('walk')!.wants = 4;
    await pass(world, 30);
    expect(by('walk')!.got).toBeGreaterThan(3.5);
    // autogroup is switched off: now every thread needs a nice value of its own
    const threads = new Map<number, number>();
    const { file } = world;
    world.file = (name) => (name.endsWith('/sched_autogroup_enabled') ? '0\n' : file(name));
    world.getNice = (id) => threads.get(id) ?? 0;
    world.setNice = (id, nice) => void threads.set(id, nice);
    await pass(world, 3);
    expect(['walk', 'side'].map((name) => world.getNice(by(name)!.pid * 100))).toEqual([0, 19]);
    for (const { pid } of world.spawned) world.kill(-pid, 'SIGTERM');
    await pass(world, 3);
    expect(await Promise.all(codes)).toEqual([143, 143, 143, 143]);
  });

  it('counts the workers from the cores that the command may use, where the machine has more', async () => {
    const { world, deps } = simulated();
    [world.cores, world.usable] = [16, () => 6];
    const codes = (['critical', 'high', 'normal', 'low'] as const).map((priority) => (world.commands.set(priority, { wants: 1, work: 5 }), run(command(priority, priority), deps)));
    await pass(world, 60);
    expect(await Promise.all(codes)).toEqual([0, 0, 0, 0]);
    expect(world.spawned.map((s) => `${s.name} ${s.env.FAE_POWER_WORKERS}`).sort()).toEqual(['critical 6', 'high 5', 'low 2', 'normal 3']);
    // a machine that is smaller by now than what this process was told
    [world.cores, world.usable] = [2, () => 6];
    world.commands.set('later', { wants: 1, work: 5 });
    const later = run(command('later', 'critical'), deps);
    await pass(world, 20);
    expect([await later, world.spawned.at(-1)!.env.FAE_POWER_WORKERS]).toEqual([0, '2']);
  });

  it('on a small computer starts one task after the other, also when nobody said what they need', async () => {
    const { world, deps } = simulated();
    [world.total, world.taken] = [8 * GB, 4 * GB];
    const names = ['a', 'b', 'c'];
    for (const name of names) world.commands.set(name, { wants: 1, work: 30, grows: 2 * GB });
    const codes = names.map((name) => run(command(name, 'normal'), deps));
    let most = 0;
    await pass(world, 150, () => void (most = Math.max(most, world.spawned.filter((s) => world.procs.has(s.pid)).length)));
    expect(await Promise.all(codes)).toEqual([0, 0, 0]);
    expect([most, world.spawned.map((s) => s.env.FAE_POWER_WORKERS)]).toEqual([1, ['2', '2', '2']]);
  });

  it('on a small computer starts a more important task beside a server that never ends; an equal one waits, hears why, and starts once it says what it needs', async () => {
    const { world, deps, by, said } = simulated();
    [world.total, world.taken] = [8 * GB, 4.8 * GB];
    for (const name of ['server', 'high', 'low', 'sized']) world.commands.set(name, { wants: 0.2 });
    const codes = [run(command('server', 'low'), deps)];
    await pass(world, 4);
    codes.push(run(command('high', 'high'), deps), run(command('low', 'low', { wait: 1 }), deps));
    await pass(world, 15);
    expect([by('server'), by('high'), by('low')].map(Boolean)).toEqual([true, true, false]);
    await pass(world, 60);
    expect(await codes.pop()).toBe(3);
    expect(said.filter((line) => line.includes('"low" (low) waits')).at(-1)).toMatch(
      /: 3\.2 GB of memory is free, and "(server|high)" \((low|high)\) did not say what it needs: one after the other, unless one of them says --memory$/,
    );
    codes.push(run(command('sized', 'low', { memory: 1 }), deps));
    await pass(world, 10);
    expect(by('sized')).toBeDefined();
    for (const name of ['server', 'high', 'sized']) world.kill(-by(name)!.pid, 'SIGTERM');
    await pass(world, 3);
    expect(await Promise.all(codes)).toEqual([143, 143, 143]);
  });

  it('says for as long as it is so that a larger share was refused, where only nice values count', async () => {
    const { world, deps, by, registry } = simulated();
    withoutAutogroup(world);
    world.commands.set('build', { wants: 1 });
    const code = run(command('build', 'low'), deps);
    await pass(world, 6);
    expect([by('build')!.nice, registry.read().tasks[0]!.note]).toEqual([19, null]);
    set({ task: 'build', priority: 'high' }, deps);
    for (const seconds of [5, 20]) {
      await pass(world, seconds);
      expect(registry.read().tasks[0]).toMatchObject({ priority: 'high', note: 'a larger share again needs administrator rights' });
    }
    // it is what it asked for again
    set({ task: 'build', priority: 'low' }, deps);
    await pass(world, 5);
    expect([by('build')!.nice, registry.read().tasks[0]!.note]).toEqual([19, null]);
    world.kill(-by('build')!.pid, 'SIGTERM');
    await pass(world, 3);
    expect(await code).toBe(143);
  });

  it.each(['with autogroup', 'without it'])('a command does not keep what a rule of `manage` gave the program that starts it: %s', async (how) => {
    const { world, deps, by, registry } = simulated();
    const autogroup = how === 'with autogroup';
    if (!autogroup) withoutAutogroup(world, () => true);
    const rule = { ...EMPTY, name: 'lanes', priority: 'low', holder: [40, world.procs.get(40)!.start], beat: Date.now(), sessions: [] } as unknown as Task;
    registry.write(rule);
    // what a program takes over from the one that starts it: with autogroup a session begins with 0 of its own
    for (const name of ['film', 'build', 'other']) world.commands.set(name, { nice: autogroup ? 0 : 19, oom: 500 });
    const codes = [run(command('film', 'critical'), deps), run(command('build', 'normal'), deps)];
    await pass(world, 2);
    // a part of the command that chose its own place in the order of memory, as a browser does for its pages
    const page = world.add({ ppid: by('film')!.pid, oom: 300 });
    await pass(world, 8);
    expect([by('film'), page, by('build')].map((p) => [p!.nice, p!.oom])).toEqual([[0, 0], [0, 300], [13, 250]]); // prettier-ignore
    // one that is started at this moment takes the old values over from a program that has them for a moment more
    const late = world.add({ ppid: by('film')!.pid, nice: autogroup ? 0 : 19, oom: 500 });
    await pass(world, 3);
    expect([late.nice, late.oom]).toEqual([0, 0]);
    // this one was started elsewhere: what a part of it has comes from itself
    codes.push(run(command('plain', 'critical'), deps));
    await pass(world, 5);
    const part = world.add({ ppid: by('plain')!.pid, oom: 500 });
    await pass(world, 3);
    expect([by('plain')!.oom, part.oom]).toEqual([0, 500]);
    // no rule gave it to this one
    registry.remove(rule.id);
    codes.push(run(command('other', 'critical'), deps));
    await pass(world, 5);
    expect([by('other')!.nice, by('other')!.oom]).toEqual([autogroup ? 0 : 19, 500]);
    for (const { pid } of world.spawned) world.kill(-pid, 'SIGTERM');
    await pass(world, 3);
    expect(await Promise.all(codes)).toEqual([143, 143, 143, 143]);
  });

  it('takes nothing for good from a command beside programs of a less important rule, which keep theirs', async () => {
    const { world, deps, by, registry } = simulated();
    withoutAutogroup(world);
    const rule = { ...EMPTY, name: 'lanes', priority: 'normal', holder: [40, world.procs.get(40)!.start], beat: Date.now(), sessions: [] } as unknown as Task;
    registry.write(rule);
    for (const name of ['high', 'low']) world.commands.set(name, { wants: 1 });
    const codes = [run(command('high', 'high'), deps), run(command('low', 'low'), deps)];
    await pass(world, 20);
    // the one below that rule gives way as ever
    expect([by('high')!.nice, by('low')!.nice, registry.read().tasks.map((t) => t.note)]).toEqual([0, 19, [null, null, null]]);
    const s = status({ rules: null }, deps);
    await pass(world, 2);
    expect((await s).tasks.map((t) => [t.name, t.share.nice, t.why])).toEqual([
      ['high', 0, 'keeps its full share, as "lanes" (normal) below it does'],
      ['lanes', 0, 'keeps the share it has: this account could not give it back'],
      ['low', 19, 'gives way to what is more important'],
    ]);
    // once nobody below it is left
    registry.remove(rule.id);
    await pass(world, 3);
    expect(by('high')!.nice).toBe(7);
    for (const { pid } of world.spawned) world.kill(-pid, 'SIGTERM');
    await pass(world, 3);
    expect(await Promise.all(codes)).toEqual([143, 143]);
  });

  // regression: it was in the group of the outer one's command, which hears of a signal as a whole, and heard it once more from here
  it.each(['linux', 'win32'])('inside another task gives its command a session of its own with the same share, and every signal once: %s', async (platform) => {
    const { world, deps, by } = simulated();
    world.platform = platform;
    world.procs.get(world.pid)!.nice = 13;
    const { file } = world;
    world.file = (name) => file(name.replace('/self/autogroup', `/${world.pid}/autogroup`));
    const code = run(command('build', 'low'), { ...deps, env: { FAE_POWER_WORKERS: '2' } });
    const linux = platform === 'linux';
    expect(world.spawned).toMatchObject([{ env: { FAE_POWER_WORKERS: '2' }, detached: linux }]);
    const { pid } = by('build')!;
    if (linux) expect(by('build')!.nice).toBe(13);
    const { kill } = world;
    world.kill = (to, signal) => void world.signals.push([to, signal as string]);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.emit(signal, signal);
    expect(world.signals).toEqual(linux ? [[-pid, 'SIGINT'], [-pid, 'SIGTERM'], [-pid, 'SIGHUP']] : []); // prettier-ignore
    kill(pid, 'SIGKILL');
    expect(await code).toBe(137);
  });

  it('gives a signal that comes twice within a fifth of a second to the command once', async () => {
    const { world, deps, by } = simulated();
    world.commands.set('build', { wants: 1 });
    // a command that hears every signal and goes on
    const { kill } = world;
    world.kill = (pid, signal) => void world.signals.push([pid, signal as string]);
    const code = run(command('build', 'normal'), deps);
    await pass(world, 5);
    // as Ctrl+C: from the terminal, and once more from npm
    const heard: [NodeJS.Signals, number][] = [['SIGHUP', 60], ['SIGHUP', 60], ['SIGUSR2', 250], ['SIGUSR2', 0]]; // prettier-ignore
    for (const [signal, ms] of heard) {
      process.emit(signal, signal);
      await vi.advanceTimersByTimeAsync(ms);
    }
    expect(world.signals.map(([pid, signal]) => [pid === -by('build')!.pid, signal])).toEqual([[true, 'SIGHUP'], [true, 'SIGUSR2'], [true, 'SIGUSR2']]); // prettier-ignore
    kill(-by('build')!.pid, 'SIGKILL');
    await pass(world, 1);
    expect(await code).toBe(137);
  });

  it.each(['while it is held', 'while the guard hears of the hold'])('lets a task go on at once that a signal reaches %s, and does not hold it again', async (when) => {
    const { world, deps, by } = simulated();
    for (const name of ['lint', 'walk']) world.commands.set(name, { wants: 4 });
    const { kill, spawn } = world;
    // commands that hear every signal and take their time to end
    world.kill = (pid, signal) => (['SIGSTOP', 'SIGCONT'].includes(signal as string) ? kill(pid, signal) : undefined);
    let asked = 0;
    const ask = () => asked++ || process.emit('SIGTERM', 'SIGTERM');
    world.spawn = (cmd, args, options) => {
      const child = spawn(cmd, args, options);
      const stdin = child.stdin as unknown as { write: (line: string, done?: () => void) => void } | undefined;
      const write = stdin?.write;
      if (write && when.includes('guard')) stdin.write = (line, done) => write(line, () => (ask(), done?.()));
      return child;
    };
    const all = [run(command('lint', 'low', { pausable: true }), deps)];
    await pass(world, 5);
    for (let i = 0; i < 3; i++) world.add({ wants: 1 });
    all.push(run(command('walk', 'critical'), deps));
    await pass(world, 60, () => {
      if (by('walk')) by('lint')!.nice = 0;
      if (by('lint')!.stopped) ask();
      if (asked) expect(by('lint')!.stopped).toBe(false);
    });
    expect(asked).toBeGreaterThan(0);
    for (const name of ['lint', 'walk']) kill(-by(name)!.pid, 'SIGKILL');
    await pass(world, 3);
    expect(await Promise.all(all)).toEqual([137, 137]);
  });

  /** `side`, which may be held, beside `walk`: while memory is short the next look holds it, and later it goes on. */
  const beside = async (times = TIMES) => {
    const s = simulated();
    for (const name of ['side', 'walk']) s.world.commands.set(name, { wants: 1 });
    const deps = { ...s.deps, times };
    const codes = [run(command('walk', 'critical'), deps), run(command('side', 'low', { pausable: true }), deps)];
    await pass(s.world, 15);
    const memory = async (there: boolean, seconds: number) => {
      s.world.total = (there ? 16 : 4) * GB;
      await pass(s.world, seconds);
    };
    const end = async () => {
      for (const name of ['side', 'walk']) s.world.quit(s.by(name)!, 0, null);
      await pass(s.world, 1);
      expect(await Promise.all(codes)).toEqual([0, 0]);
    };
    return { ...s, side: s.by('side')!, task: () => s.registry.read().tasks.find((t) => t.name === 'side')!, memory, end };
  };

  it('stops a program that started others first and waits until it stands still, and lets it go last', async () => {
    const { world, side, task, memory, end } = await beside();
    // as a shell with job control: a job is a group of its own. This one has a lower number, since the numbers begin again
    const job = world.add({ pid: 900, ppid: side.pid });
    const same = world.add({ ppid: job.pid, sid: job.pid });
    const below = world.add({ ppid: same.pid });
    const all = [side, job, same, below];
    // a shell that starts a program at this moment is none
    job.blocks = true;
    world.lag = 30;
    const { kill } = world;
    const wrong: string[] = [];
    world.kill = (pid, signal) => {
      const to = world.hearers(pid);
      for (const p of to) {
        const parent = all.find((x) => x.pid === p.ppid);
        if (signal === 'SIGSTOP' && !p.stopped && parent && !parent.stopped) wrong.push(`${p.pid} has to stop while ${parent.pid} runs`);
        // whoever has to let it go when this ends
        if (signal === 'SIGSTOP' && !(world.guard.includes(-p.sid) && task().groups.some(([id]) => id === p.sid))) wrong.push(`nobody knows that ${p.pid} is held`);
        // of one group the kernel lets the newest go first
        if (signal === 'SIGCONT') wrong.push(...all.filter((x) => x.ppid === p.pid && x.stopped && !to.includes(x)).map((x) => `${p.pid} goes on before ${x.pid}`));
      }
      kill(pid, signal);
    };
    // a task that has just been held runs for a while before the next time
    for (const seconds of [3, 30]) {
      await memory(false, seconds);
      expect(all.map((p) => p.stopped)).toEqual(all.map(() => true));
      expect(world.guard).toEqual([-below.pid, -job.pid, -side.pid]);
      await memory(true, 15);
      expect(all.map((p) => p.stopped)).toEqual(all.map(() => false));
      expect(world.guard).toEqual([]);
    }
    expect(wrong).toEqual([]);
    await end();
  });

  it('gives a hold up when a program does not stand still in time, and tries again after a slice', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    world.lag = 1e6;
    await memory(false, 14);
    const asked = () => world.signals.filter(([, signal]) => signal === 'SIGSTOP').map(([pid]) => Math.abs(pid));
    // nobody below it was asked, and it has been let go
    expect([asked(), task().state, task().groups, world.guard]).toEqual([[side.pid], 'running', [], []]);
    expect([side, job].map((p) => [p.stopped, p.stopping])).toEqual([[false, undefined], [false, undefined]]); // prettier-ignore
    await pass(world, 20);
    expect(asked()).toHaveLength(1);
    world.lag = 30;
    await pass(world, 10);
    expect([side.stopped, job.stopped, task().state]).toEqual([true, true, 'held']);
    await memory(true, 15);
    await end();
  });

  it.each(['with autogroup', 'only nice values, which never come back'])(
    'stops a deep tree of small share also on a full machine, where each program waits long for the processor to do so: %s',
    async (how) => {
      const { world, side, task, memory, end } = await beside();
      if (how !== 'with autogroup') withoutAutogroup(world);
      const all = [side];
      for (let i = 0; i < 3; i++) all.push(world.add({ ppid: all.at(-1)!.pid, nice: 19 }));
      await pass(world, 3);
      // two seconds each with this share
      [world.lag, world.full] = [30, true];
      world.total = 4 * GB;
      let [silent, order] = [0, 500];
      await pass(world, how === 'with autogroup' ? 3 : 12, () => {
        silent = Math.max(silent, Date.now() - task().beat);
        order = Math.min(order, ...all.map((p) => p.oom));
      });
      // only the share changes for that moment
      expect(order).toBe(500);
      expect([all.map((p) => p.stopped), task().state]).toEqual([all.map(() => true), 'held']);
      // the others hear of it as soon as the hold is there: whoever says nothing for long does not count
      expect(silent).toBeLessThan(9000);
      // what they got for that moment is over
      expect(all.map((p) => p.nice)).toEqual(all.map(() => 19));
      await memory(true, 15);
      expect(all.map((p) => p.stopped)).toEqual(all.map(() => false));
      await end();
    },
  );

  // `script` hears of what it started from a descriptor only, stops itself when that was stopped, and nobody would let it go later
  it('does not hold a program that reads of a hold and stops itself then, nor anything below it, and says so; what stands beside it is held', async () => {
    const { world, side, task, memory, end } = await beside();
    const script = world.add({ ppid: side.pid, reads: true });
    const all = [side, script, world.add({ ppid: script.pid }), world.add({ ppid: side.pid })];
    const signals = () => new Set(world.signals.map(([pid]) => Math.abs(pid)));
    const why = 'a program in it, as `script` does, stops itself when it hears of a hold';
    await memory(false, 4);
    expect([all.map((p) => p.stopped), task().state, task().note]).toEqual([[true, false, false, true], 'held', `can be held only in part: ${why}`]);
    await memory(true, 45);
    expect([all.map((p) => p.stopped), task().state, signals()]).toEqual([[false, false, false, false], 'running', new Set([side.pid, all[3]!.pid])]);
    // the command itself is one
    world.signals.length = 0;
    side.reads = true;
    await memory(false, 40);
    expect([task(), world.signals]).toMatchObject([{ state: 'running', pausable: false, note: `cannot be held: ${why}` }, []]);
    await end();
  });

  it('gives a hold up at such a program that began since the look, before it or what it started is stopped', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    const below = world.add({ ppid: job.pid });
    const { kill } = world;
    world.kill = (pid, signal) => {
      if (signal === 'SIGSTOP') job.reads = true;
      kill(pid, signal);
    };
    await memory(false, 1.5);
    await when(() => world.signals.length);
    await vi.advanceTimersByTimeAsync(200);
    expect([[side, job, below].map((p) => p.stopped), task().state, world.guard]).toEqual([[false, false, false], 'running', []]);
    expect(world.signals.filter(([, signal]) => signal === 'SIGSTOP')).toEqual([[side.pid, 'SIGSTOP']]);
    await end();
  });

  it('lets a program go that went into a group of its own at the moment in which it was stopped, and holds it there', async () => {
    const { world, side, task, memory, end } = await beside();
    // as a shell starts a job: at first it is in the group of the shell
    const job = world.add({ ppid: side.pid, sid: side.pid });
    const { kill } = world;
    world.kill = (pid, signal) => {
      if (pid === job.pid && signal === 'SIGSTOP') job.sid = job.pid;
      kill(pid, signal);
    };
    await memory(false, 5);
    expect([side.stopped, job.stopped, task().groups.map(([id]) => id)]).toEqual([true, true, [side.pid, job.pid]]);
    await memory(true, 15);
    expect([side.stopped, job.stopped]).toEqual([false, false]);
    await end();
  });

  // regression: it was told to go on at every look of the hold, also when it had stopped itself by then
  it('tells such a program once to go on: what it stops itself after that stays stopped, though the hold takes a while longer', async () => {
    const { world, side, memory, end } = await beside();
    const [job, slow] = [world.add({ ppid: side.pid, sid: side.pid }), world.add({ ppid: side.pid, sid: side.pid })];
    const { kill } = world;
    world.kill = (pid, signal) => {
      // it needs three seconds to stand still
      if (pid === slow.pid && signal === 'SIGSTOP') return void setTimeout(() => kill(pid, signal), 3000);
      if (pid === job.pid && signal === 'SIGSTOP') job.sid = job.pid;
      kill(pid, signal);
      if (pid === job.pid && signal === 'SIGCONT') job.stopped = true;
    };
    await memory(false, 8);
    expect([side, slow, job].map((p) => p.stopped)).toEqual([true, true, true]);
    await memory(true, 15);
    expect([side, slow, job].map((p) => p.stopped)).toEqual([false, false, true]);
    expect(world.signals.filter(([pid, signal]) => Math.abs(pid) === job.pid && signal === 'SIGCONT')).toHaveLength(1);
    job.stopped = false;
    await end();
  });

  // regression: it was in none of the groups that go on when the hold was given up in that very moment, and stood still for ever
  it.each(['a signal comes', 'a signal comes before it gets there', 'another one reads of a hold'])('lets such a program go also when the hold is given up at once: %s', async (how) => {
    const { world, side, task, memory, end } = await beside();
    const [job, other] = [0, 0].map(() => world.add({ ppid: side.pid, sid: side.pid })) as [Sim, Sim];
    const { kill } = world;
    const known: boolean[] = [];
    // the command hears a signal and goes on
    world.kill = (pid, signal) => {
      if (!['SIGSTOP', 'SIGCONT'].includes(signal as string)) return;
      if (pid === job.pid && signal === 'SIGSTOP') {
        // whoever lets it go should the `run` be killed now
        known.push(world.guard.includes(job.pid));
        if (!how.includes('before')) job.sid = job.pid;
        if (how.includes('signal')) setTimeout(() => process.emit('SIGHUP', 'SIGHUP'), 1);
        else other.reads = true;
      } else if (signal === 'SIGCONT' && how.includes('before')) job.sid = job.pid;
      kill(pid, signal);
    };
    await memory(false, 1.5);
    await when(() => known.length);
    await vi.advanceTimersByTimeAsync(200);
    expect([[side, job, other].map((p) => p.stopped), job.sid, task().state, world.guard]).toEqual([[false, false, false], job.pid, 'running', []]);
    expect(known).toEqual([true]);
    await end();
  });

  it('leaves a program alone that got the number of one that was asked to stop', async () => {
    const { world, side, task, memory, end } = await beside();
    const [job, slow] = [0, 0].map(() => world.add({ ppid: side.pid, sid: side.pid })) as [Sim, Sim];
    const { kill } = world;
    world.kill = (pid, signal) => {
      // it ends, and somebody else has stopped the one that has its number now
      if (pid === job.pid && signal === 'SIGSTOP') world.add({ pid, stopped: true });
      // the hold is given up, since this one does not stand still
      else if (pid !== slow.pid || signal !== 'SIGSTOP') kill(pid, signal);
    };
    await memory(false, 14);
    expect([side.stopped, task().state, world.procs.get(job.pid)]).toMatchObject([false, 'running', { ppid: 1, stopped: true }]);
    expect(world.signals.filter(([pid]) => Math.abs(pid) === job.pid)).toEqual([]);
    await end();
  });

  it('stops nobody before the program knows that would let it go after the end of the `run`', async () => {
    const { world, side, memory, end } = await beside();
    const { spawn } = world;
    let [hears, deaf] = [() => {}, true];
    world.spawn = (cmd, args, options) => {
      const child = spawn(cmd, args, options);
      const stdin = child.stdin as unknown as { write: (line: string, done?: () => void) => void };
      const { write } = stdin;
      stdin.write = (line, done) => (deaf ? void (hears = () => write(line, done)) : write(line, done));
      return child;
    };
    await memory(false, 6);
    expect([world.guard, world.signals, side.stopped]).toEqual([[], [], false]);
    deaf = false;
    hears();
    await vi.advanceTimersByTimeAsync(100);
    expect([world.guard, side.stopped]).toEqual([[-side.pid], true]);
    await memory(true, 15);
    await end();
  });

  elsewhere('gives that program a line with which the shell lets go the groups that it heard of last, and nobody else', async () => {
    const { world, memory, end } = await beside();
    await memory(false, 4);
    await memory(true, 15);
    await end();
    const play = (input: string) => spawnSync('/bin/sh', ['-c', `kill() { echo "$*"; }; ${world.line}`], { encoding: 'utf8', input }).stdout;
    expect(play('-7 -8\n\n-102 -100\n')).toBe('-CONT -102\n-CONT -100\n');
    expect(play('103 -102\n')).toBe('-CONT 103\n-CONT -102\n');
    expect(play('-102 -100\n\n')).toBe('');
  });

  it('leaves what somebody stops after a hold as it is', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    await memory(false, 4);
    world.total = 16 * GB;
    await when(() => task().state !== 'held');
    [job.stopped, world.signals.length] = [true, 0];
    await pass(world, 60);
    expect([job.stopped, world.signals]).toEqual([true, []]);
    job.stopped = false;
    await end();
  });

  it('is held again soon after a hold, and what let it go then lets it alone now', async () => {
    const { world, side, task, memory, end } = await beside({ ...TIMES, slice: 0, step: 0, calm: 0 });
    await memory(false, 4);
    world.total = 16 * GB;
    await when(() => !side.stopped);
    world.total = 4 * GB;
    await when(() => side.stopped);
    world.signals.length = 0;
    await pass(world, 40);
    expect([task().state, world.signals]).toEqual(['held', []]);
    world.total = 16 * GB;
    await pass(world, 4);
    await end();
  });

  it('does not say that a task is held of which nothing can be held, and holds the next one instead', async () => {
    const { world, deps, by, registry, side, task, memory } = await beside();
    // a part of the first group runs with the rights of another account, as with sudo
    const part = world.add({ ppid: side.pid, sid: side.pid, euid: 0, wants: 1 });
    world.commands.set('next', { wants: 0.5 });
    const more = run(command('next', 'normal', { pausable: true }), deps);
    await pass(world, 10);
    const why = 'some of it belongs to another account or stands still already';
    expect(task()).toMatchObject({ state: 'running', pausable: false, note: `cannot be held: ${why}` });
    await memory(false, 4);
    expect([side.stopped, part.stopped, by('next')!.stopped]).toEqual([false, false, true]);
    expect(registry.read().tasks.map((t) => [t.name, t.state, t.groups.length]).sort()).toEqual([['next', 'held', 1], ['side', 'running', 0], ['walk', 'running', 0]]); // prettier-ignore
    expect(task().gets).toBeGreaterThan(0);
    // that program is over: now it can be held
    await memory(true, 15);
    world.quit(part, 0, null);
    await pass(world, 3);
    expect(task()).toMatchObject({ pausable: true, note: null });
    await memory(false, 4);
    expect([side.stopped, task().state]).toEqual([true, 'held']);
    // a part of it that begins later in a group of its own goes on
    const late = world.add({ ppid: side.pid, euid: 0 });
    await pass(world, 3);
    expect([late.stopped, task().state, task().note]).toEqual([false, 'held', `can be held only in part: ${why}`]);
    // somebody lets it go by hand: it is said to be held, so it is
    world.kill(-side.pid, 'SIGCONT');
    await pass(world, 3);
    expect([side.stopped, task().state]).toEqual([true, 'held']);
    for (const { pid } of world.spawned) world.kill(-pid, 'SIGKILL');
    await pass(world, 3);
    expect(await more).toBe(137);
  });

  it('says that a task is not held any more after a signal that its command survives, and holds the next one instead', async () => {
    const { world, deps, by, side, task, memory, end } = await beside();
    const { kill } = world;
    world.kill = (pid, signal) => (signal === 'SIGUSR1' ? undefined : kill(pid, signal));
    process.emit('SIGUSR1', 'SIGUSR1');
    world.commands.set('next', { wants: 0.5 });
    const next = run(command('next', 'normal', { pausable: true }), deps);
    await pass(world, 10);
    await memory(false, 14);
    expect([side.stopped, by('next')!.stopped]).toEqual([false, true]);
    expect(task()).toMatchObject({ state: 'running', pausable: false, note: 'not held any more after a signal' });
    const s = status({ rules: null }, deps);
    await pass(world, 2);
    expect((await s).tasks.map((t) => [t.name, t.does]).sort()).toEqual([['next', 'hold'], ['side', 'run'], ['walk', 'run']]); // prettier-ignore
    await memory(true, 15);
    world.quit(by('next')!, 0, null);
    await pass(world, 1);
    expect(await next).toBe(0);
    await end();
  });

  it('gives a program that runs with the rights of another account neither a share nor a signal, though the command started it', async () => {
    const { world, side, memory, end } = await beside();
    const other = world.add({ ppid: side.pid, euid: 0 });
    world.signals.length = 0;
    await memory(false, 5);
    await memory(true, 15);
    expect([other.nice, other.oom, world.signals.filter(([pid]) => Math.abs(pid) === other.pid)]).toEqual([0, 0, []]);
    await end();
  });

  it('waits as long as it was told also when the clock is set meanwhile', async () => {
    const { world, deps } = simulated();
    world.add({ wants: 4 });
    let code: number | null = null;
    void run(command('build', 'normal', { wait: 2 }), deps).then((c) => (code = c));
    await pass(world, 60);
    vi.setSystemTime(Date.now() + 3_600_000);
    await pass(world, 50);
    expect(code).toBeNull();
    await pass(world, 15);
    expect(code).toBe(3);
  });

  it('stops what a program started that itself waits inside the kernel, as one does until the program that it starts is there', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    side.deep = true;
    await memory(false, 5);
    expect([job.stopped, task().state]).toEqual([true, 'held']);
    expect(world.signals.slice(0, 2)).toEqual([
      [side.pid, 'SIGSTOP'],
      [job.pid, 'SIGSTOP'],
    ]);
    await memory(true, 15);
    expect([job.stopped, task().state]).toEqual([false, 'running']);
    await end();
  });

  it('stops also a program of the group that began while the processes were listed, and one that this one started in the same way', async () => {
    const { world, side, memory, end } = await beside();
    const { list, kill } = world;
    let [late, later]: Sim[] = [];
    world.list = (dir) => {
      const found = list(dir);
      if (dir !== '/proc' || !side.stopped) return found;
      late ??= world.add({ ppid: side.pid, sid: side.pid });
      if (later || !world.signals.some(([pid]) => pid === late?.pid)) return found;
      later = world.add({ ppid: late.pid, sid: side.pid });
      kill(late.pid, 'SIGSTOP');
      return found;
    };
    // it was asked, and stands still a moment later
    world.kill = (pid, signal) => (pid === late?.pid && !later ? void world.signals.push([pid, signal as string]) : kill(pid, signal));
    await memory(false, 3);
    expect([side, late, later].map((p) => p?.stopped)).toEqual([true, true, true]);
    await memory(true, 15);
    expect([side, late, later].map((p) => p?.stopped)).toEqual([false, false, false]);
    await end();
  });

  it('lets such a program go that went into a group of its own at the moment in which it was stopped, and holds it there', async () => {
    const { world, side, task, memory, end } = await beside();
    const { list, kill } = world;
    let late: Sim | undefined;
    world.list = (dir) => {
      const found = list(dir);
      if (dir === '/proc' && side.stopped) late ??= world.add({ ppid: side.pid, sid: side.pid });
      return found;
    };
    world.kill = (pid, signal) => {
      const hears = signal === 'SIGSTOP' && late && world.hearers(pid).includes(late);
      kill(pid, signal);
      if (hears) late!.sid = late!.pid;
    };
    await memory(false, 5);
    expect([late!.sid, late!.stopped, task().groups.map(([id]) => id)]).toEqual([late!.pid, true, [side.pid, late!.pid]]);
    await memory(true, 15);
    expect([side.stopped, late!.stopped]).toEqual([false, false]);
    await end();
  });

  it('does not stop a program that has the number of a group by then that ended while the others were stopped', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    world.lag = 30;
    const { kill } = world;
    let other = job;
    world.kill = (pid, signal) => {
      kill(pid, signal);
      if (other !== job) return;
      world.quit(job, 0, null);
      other = world.add({ pid: job.pid });
    };
    await memory(false, 5);
    expect([other === job, side.stopped, other.stopped, other.stopping, task().state]).toEqual([false, true, false, undefined, 'held']);
    await memory(true, 15);
    expect(world.signals.filter(([pid]) => Math.abs(pid) === job.pid)).toEqual([]);
    await end();
  });

  it('holds also a group that began since, and one in the place of a group that has ended; the registry and the guard know of both', async () => {
    const { world, side, task, memory, end } = await beside();
    const job = world.add({ ppid: side.pid });
    const groups = () => task().groups.map(([id]) => id);
    await memory(false, 3);
    expect([side.stopped, job.stopped, groups()]).toEqual([true, true, [side.pid, job.pid]]);
    const more = world.add({ ppid: side.pid });
    await pass(world, 3);
    expect([more.stopped, groups(), world.guard]).toEqual([true, [side.pid, job.pid, more.pid], [-more.pid, -job.pid, -side.pid]]);
    world.quit(job, null, 'SIGKILL');
    const last = world.add({ ppid: side.pid });
    await pass(world, 3);
    expect([last.stopped, groups(), world.guard]).toEqual([true, [side.pid, more.pid, last.pid], [-last.pid, -more.pid, -side.pid]]);
    await memory(true, 15);
    expect([side, more, last].map((p) => p.stopped)).toEqual([false, false, false]);
    await end();
  });

  it('does not let go what the command itself has stopped', async () => {
    const { world, side, task, memory, end } = await beside();
    const [asleep, job] = [world.add({ ppid: side.pid, stopped: true }), world.add({ ppid: side.pid })];
    await memory(false, 5);
    expect([job.stopped, task().groups.map(([id]) => id)]).toEqual([true, [side.pid, job.pid]]);
    await memory(true, 15);
    expect([side, asleep, job].map((p) => p.stopped)).toEqual([false, true, false]);
    await end();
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
    [3, MacWorld],
    [20, MacWorld],
    [35, MacWorld],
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
    const [behind, phases] = [new Map<string, number>(), [] as number[]];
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
        // how long a task stays in the background when it does not end there
        if (p.nice === BEHIND) behind.set(o.name, behind.get(o.name) ?? t);
        else if (behind.has(o.name)) {
          if (up.some((x) => PRIORITIES.indexOf(x.o.priority) > PRIORITIES.indexOf(o.priority))) phases.push(t - behind.get(o.name)!);
          behind.delete(o.name);
        }
        // of two that want the same, the more important one gets no less, but for the few seconds until everybody has looked
        for (const other of up) {
          const key = `${o.name} ${other.o.name}`;
          const less = PRIORITIES.indexOf(o.priority) > PRIORITIES.indexOf(other.o.priority) && o.pausable === other.o.pausable && p.wants === other.p.wants && p.got < other.p.got - 0.01;
          const long = less ? (worse.get(key) ?? 0) + 0.5 : 0;
          worse.set(key, long);
          // on a Mac the looks are further apart, and one task after the other goes into the background
          if (long > (Kind === MacWorld ? 30 : 3 * (TIMES.tick / 1000))) expect.fail(`seed ${seed}, ${t} s: ${key} for ${long} s`);
        }
      }
      return false;
    });
    expect([...codes.values()], `seed ${seed}`).toEqual(tasks.map(() => 0));
    for (const at of starts.values()) at.forEach((s, i) => i && expect(s - at[i - 1]!).toBeGreaterThanOrEqual((TIMES.slice - TIMES.tick) / 1000));
    const own = new Set(world.spawned.map((s) => s.pid));
    expect(world.signals.filter(([pid]) => !own.has(Math.abs(pid)))).toEqual([]);
    expect(strangers.map((p) => [p.nice, p.oom, p.stopped])).toEqual([
      [0, 0, false],
      [0, 0, false],
    ]);
    expect(registry.read().tasks).toEqual([]);
    // of the first twenty days those with the most holds, on a Mac with the most tasks in the background, and one that comes back
    if (world instanceof MacWorld) {
      expect(world.tools.filter(([, , args]) => args[0] === '-b').length).toBeGreaterThan(1);
      expect(phases).toHaveLength(seed === 35 ? 1 : 0);
      for (const s of phases) expect(s).toBeGreaterThanOrEqual(TIMES.calm / 1000);
    } else expect(holds > 0).toBe(Kind === World);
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

  it("keeps a task whose `run` this account may not touch: one from an administrator's prompt is alive", () => {
    const { world, registry } = on();
    const t = { ...EMPTY, kind: 'run', name: 'build', priority: 'normal', holder: [4711, null], sessions: [] } as unknown as Task;
    const at = (code: string, beat = Date.now()) => {
      registry.write({ ...t, beat });
      world.kill = () => {
        throw Object.assign(new Error(`kill ${code}`), { code, syscall: 'kill' });
      };
      return [look(world, registry, Date.now()).tasks.length, registry.read().tasks.length];
    };
    // libuv: ERROR_INVALID_PARAMETER, no such process, is ESRCH; ERROR_ACCESS_DENIED is EPERM
    expect([at('EPERM'), at('ESRCH')]).toEqual([[1, 1], [0, 0]]); // prettier-ignore
    // its number was given to a program that this account may not touch either: then the time tells
    expect(at('EPERM', Date.now() - TIMES.stale - 1)).toEqual([0, 0]);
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

describe('machine power: `power run` in a simulated Mac', () => {
  const at = () => {
    const s = simulated(MacWorld);
    const start = (name: string, priority: Priority, o: Partial<Sim> = {}) => {
      s.world.commands.set(name, o);
      return run(command(name, priority), s.deps);
    };
    const shown = async () => {
      const told = status({ rules: null }, s.deps);
      await pass(s.world, 2);
      return told;
    };
    const quit = async (...names: string[]) => {
      for (const name of names) s.world.quit(s.by(name)!, 0, null);
      await pass(s.world, 1);
    };
    /** `slow` in the background, because `walk` misses the processor. */
    const both = async (o: Partial<Sim> = {}) => {
      const slow = start('slow', 'low', { wants: 4, ...o });
      await pass(s.world, 5);
      const walk = start('walk', 'critical', { wants: 4 });
      await pass(s.world, 25);
      return { slow, walk };
    };
    return { ...s, start, shown, quit, both };
  };

  it('puts the less important task into the background while a more important one misses the processor, and takes it out again', async () => {
    const { world, start, shown, quit, by, registry } = at();
    const slow = start('slow', 'low', { wants: 4 });
    await pass(world, 20);
    expect([world.names(by('slow')), by('slow')!.got]).toEqual(['front', 4]);
    // whoever had to take it out, if this `run` were killed now, reads there that it is in
    const written: unknown[] = [];
    world.before = (how) => how === '-b' && written.push(registry.read().tasks.find((t) => t.name === 'slow')!.back);
    const walk = start('walk', 'critical', { wants: 4 });
    await pass(world, 25);
    expect(world.names(by('walk'), by('slow'))).toBe('front behind');
    expect(written).toEqual([expect.any(Number)]);
    expect(by('walk')!.got).toBeGreaterThan(3.9);
    const s = await shown();
    expect(s.tasks.map((t) => [t.name, t.share, t.note])).toEqual([
      ['walk', { nice: 0, oom: 0, background: false }, null],
      ['slow', { nice: 0, oom: 0, background: true }, null],
    ]);
    expect(s.administrator).toBe(false);
    expect(format(s)).toMatch(/^ {2}low +slow .* in the background: "walk" \(critical\) (misses|uses) /m);
    // the more important one ends: the next look takes the other one out
    await quit('walk');
    await pass(world, TIMES.stale / 2000 + 1);
    expect([await walk, world.names(by('slow')), by('slow')!.got]).toEqual([0, 'front', 4]);
    expect((await shown()).tasks[0]).toMatchObject({ share: { background: false }, why: 'keeps its full share' });
    await quit('slow');
    expect([await slow, registry.read().tasks]).toEqual([0, []]);
    // no other tool, and nobody else
    const pid = String(world.spawned[0]!.pid);
    expect(world.tools.filter(([, cmd]) => cmd !== '/bin/ps').map(([, ...x]) => x)).toEqual(['-b', '-B'].map((how) => ['/usr/sbin/taskpolicy', [how, '-p', pid]]));
    expect(world.signals).toEqual([]);
  });

  it('does not flutter beside a task that wants the processor every few seconds only', async () => {
    const { world, both, quit, by } = at();
    const { slow, walk } = await both();
    let [t, was] = [0, 'behind'];
    const changes: number[] = [];
    await pass(world, 900, () => {
      t += 0.5;
      by('walk')!.wants = t % 40 < 15 ? 4 : 0;
      const now = world.names(by('slow'));
      if (now !== was) changes.push(t);
      was = now;
    });
    expect(changes.length).toBeGreaterThan(4);
    // 5 s until it goes there, 10 s of room until it comes back, and at most one look less
    changes.forEach((at, i) => i && expect(at - changes[i - 1]!).toBeGreaterThanOrEqual(TIMES.settle / 1000));
    expect(changes.length).toBeLessThan((900 / 40) * 2 + 1);
    await quit('walk', 'slow');
    await Promise.all([slow, walk]);
  });

  it('leaves everybody alone while there is room for all', async () => {
    const { world, start, quit } = at();
    const all = [start('slow', 'low', { wants: 2 }), start('walk', 'critical', { wants: 2 })];
    await pass(world, 60);
    await quit('slow', 'walk');
    await Promise.all(all);
    expect(world.tools.filter(([, cmd]) => cmd !== '/bin/ps')).toEqual([]);
  });

  it('takes a task out that `power set` makes as important, and with it all that it started meanwhile', async () => {
    const { world, both, quit, by, deps } = at();
    const { slow, walk } = await both();
    const [child, foreign] = [world.add({ ppid: by('slow')!.pid }), world.add({ ppid: by('slow')!.pid, uid: 2000 })];
    const grandchild = world.add({ ppid: child.pid });
    // one more begins between the list and the call
    let late: Sim | null = null;
    world.before = (how, pid) => how === '-B' && pid === by('slow')!.pid && (late ??= world.add({ ppid: pid }));
    expect(world.names(child, grandchild, foreign)).toBe('behind behind behind');
    set({ task: 'slow', priority: 'critical' }, deps);
    await pass(world, 10);
    // what runs under another account by now only an administrator can take out
    expect(world.names(by('slow'), child, grandchild, late, foreign)).toBe('front front front front behind');
    await quit('slow', 'walk');
    await Promise.all([slow, walk]);
  });

  it('leaves what was in the background before, with what that starts, and what goes there by itself', async () => {
    const { world, start, both, quit, by } = at();
    const slow = start('early', 'low', { wants: 1 });
    await pass(world, 5);
    const root = by('early')!;
    // `taskpolicy -b -p` of somebody else, and a program that marks itself
    const [put, itself] = [world.add({ ppid: root.pid, from: { outside: true, inside: false } }), world.add({ ppid: root.pid, from: { outside: false, inside: true } })];
    await pass(world, 10);
    const rest = await both();
    const child = world.add({ ppid: put.pid });
    expect(world.names(root, put, itself, child)).toBe('behind behind behind behind');
    await pass(world, 10);
    await quit('walk', 'slow');
    await pass(world, 10);
    expect(world.names(root, put, itself, child)).toBe('front behind behind behind');
    await quit('early');
    await Promise.all([slow, rest.slow, rest.walk]);
    expect(world.names(put, itself, child)).toBe('behind behind behind');
  });

  it('puts a program there also when its priority has sunk as low by itself', async () => {
    const { world, start, quit, by } = at();
    const slow = start('slow', 'low', { wants: 1 });
    await pass(world, 5);
    const walk = start('walk', 'critical', { wants: 4 });
    await pass(world, 6);
    // so many want the processor that the one thread of `slow`, which had its core at first, gets a part of it
    const many = Array.from({ length: 5 }, () => world.add({ ppid: by('walk')!.pid, wants: 4 }));
    await pass(world, 1);
    expect([world.names(by('slow')), world.pri(by('slow')!)]).toEqual(['front', 2]);
    await pass(world, 20);
    expect(world.names(by('slow'))).toBe('behind');
    for (const p of many) world.quit(p, 0, null);
    await quit('walk');
    await pass(world, 9);
    expect(world.names(by('slow'))).toBe('front');
    await quit('slow');
    await Promise.all([slow, walk]);
  });

  it('takes out with the rest a program that somebody else put there after it was seen outside: it looks like one that sank by itself', async () => {
    const { world, start, quit, by } = at();
    const slow = start('slow', 'low', { wants: 4 });
    await pass(world, 5);
    const child = world.add({ ppid: by('slow')!.pid });
    await pass(world, 10);
    // `taskpolicy -b -p` of somebody else; the list of the programs is the same as for one that sank (the test above)
    world.settle(Object.assign(child, { from: { outside: true, inside: false } }));
    await pass(world, 10);
    expect(world.names(by('slow'), child)).toBe('front behind');
    const walk = start('walk', 'critical', { wants: 4 });
    await pass(world, 25);
    expect(world.names(by('slow'), child)).toBe('behind behind');
    await quit('walk');
    await pass(world, 9);
    expect(world.names(by('slow'), child)).toBe('front front');
    await quit('slow');
    await Promise.all([slow, walk]);
  });

  it('changes nothing for a command that is started in the background', async () => {
    const { world, both, quit, by, shown } = at();
    for (const pid of [40, 50]) world.settle(Object.assign(world.procs.get(pid)!, { from: { outside: false, inside: true } }));
    const { slow, walk } = await both();
    expect(world.names(by('slow'), by('walk'))).toBe('behind behind');
    expect((await shown()).tasks.map((t) => [t.share.background, t.why])).toEqual([
      [true, 'in the background, as before it began'],
      [true, 'in the background, as before it began'],
    ]);
    await quit('slow', 'walk');
    await Promise.all([slow, walk]);
    expect(world.tools.filter(([, cmd]) => cmd !== '/bin/ps')).toEqual([]);
  });

  it('says so when the system did not put a task there', async () => {
    const { world, both, quit, shown } = at();
    world.deaf = true;
    const { slow, walk } = await both();
    await pass(world, 10);
    const s = await shown();
    expect(s.tasks[1]).toMatchObject({ name: 'slow', note: 'macOS did not put it into the background' });
    expect(format(s)).toContain('(macOS did not put it into the background)');
    // each of them once, and not at every look
    expect(world.tools.filter(([, cmd]) => cmd !== '/bin/ps')).toHaveLength(1);
    await quit('walk');
    await pass(world, 9);
    expect((await shown()).tasks[0]!.note).toBeNull();
    await quit('slow');
    await Promise.all([slow, walk]);
  });

  it('takes out what a command leaves behind when it ends', async () => {
    const { world, both, quit, by } = at();
    const { slow, walk } = await both();
    const child = world.add({ ppid: by('slow')!.pid, sid: by('slow')!.pid });
    await quit('slow');
    expect([await slow, world.names(child)]).toEqual([0, 'front']);
    await quit('walk');
    await walk;
  });

  it('takes a task out whose `run` was killed, at the next power command, but for what was there before', async () => {
    const { world, deps, registry, shown } = at();
    const behind = { outside: true, inside: false };
    const root = world.add({ from: behind, wants: 1 });
    const [child, before, stranger] = [world.add({ ppid: root.pid }), world.add({ ppid: root.pid }), world.add({ from: behind })];
    const later = world.add({ ppid: before.pid });
    const id = (p: Sim): [number, number] => [p.pid, p.start];
    const dead = { ...EMPTY, kind: 'run', name: 'slow', priority: 'low', holder: [77, 1], sessions: [id(root)], back: Date.now(), before: [id(before)] } as Task;
    registry.write(dead);
    // the first command cannot do it: its file stays for the next one
    const { tool } = world;
    world.tool = ((cmd: string, args: string[]) => (cmd === '/bin/ps' ? (tool as System['tool'])(cmd, args) : null)) as never;
    expect((await shown()).tasks).toEqual([]);
    expect(registry.read().tasks).toHaveLength(1);
    world.tool = tool;
    expect(() => set({ task: 'slow', priority: 'low' }, deps)).toThrow('no task "slow"');
    expect(world.names(root, child, before, later, stranger)).toBe('front front behind behind behind');
    expect(registry.read().tasks).toEqual([]);
  });

  it('looks less often the more its tools cost: about one per cent of a core, and never so late that it seems gone', async () => {
    const { world, start, quit, registry } = at();
    const code = start('slow', 'low', { wants: 1 });
    await pass(world, 20);
    const [paid, from] = [world.paid, Date.now()];
    let oldest = 0;
    await pass(world, 600, () => void (oldest = Math.max(oldest, Date.now() - registry.read().tasks[0]!.beat)));
    expect((world.paid - paid) / ((Date.now() - from) / 1000)).toBeLessThan(0.0125);
    expect(oldest).toBeLessThan(TIMES.stale);
    await quit('slow');
    expect(await code).toBe(0);
  });

  it('works as root as well, says that nothing needs it, and leaves what runs under another account alone there too', async () => {
    const { world, start, both, quit, by, shown } = at();
    world.uid = 0;
    const { slow, walk } = await both({ uid: 0 });
    expect(world.names(by('slow'))).toBe('behind');
    expect(format(await shown())).toMatch(/\n {2}this runs as root, which it does not need: /);
    // root could, but neither takes the one out nor puts the other one there
    const inside = world.add({ ppid: by('slow')!.pid, uid: 1000 });
    await quit('walk');
    await pass(world, 9);
    const outside = world.add({ ppid: by('slow')!.pid, uid: 1000 });
    expect(world.names(by('slow'), inside, outside)).toBe('front behind front');
    const next = start('next', 'critical', { wants: 4 });
    await pass(world, 25);
    expect(world.names(by('slow'), inside, outside)).toBe('behind behind front');
    await quit('slow', 'next');
    await Promise.all([slow, walk, next]);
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
  spawn: () => {
    throw new Error('nothing may be started here');
  },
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
/** The form of `ps -Ao pid=,ppid=,pgid=,uid=,rss=,pri=,state=,time=,lstart=` on macOS, from the source of its ps (print.c); the figures are made up. */
const MAC_PS = `    1     0     1     0   9000  37 Ss     1:02.50 Sun Dec 27 08:00:01 2026
   50    40    50   501  40000  31 S+     0:00.31 Sun Dec 27 15:46:27 2026
  900    50   900   501 524288   4 R      2:05.25 Sun Dec 27 15:46:30 2026
  901   900   900   501  80000   0 RN   123:00.00 Sun Dec  6 15:46:31 2026
  902     1   902    -2    100  31 T      0:00.00 Sun Dec 27 15:46:31 2026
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
    expect(list[2]).toEqual({ pid: 900, ppid: 50, pgid: 900, sid: 900, uid: 501, memory: GB / 2, pri: 4, state: 'R', cpu: 125.25, start: Date.UTC(2026, 11, 27, 15, 46, 30) / 1000 });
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

  it('holds from the top down, nothing below a group that goes on, and nothing that stands still already', () => {
    const ids = (list: Process[], procs: OwnProcess[]) => groupsOf(list, procs).map(([id]) => id);
    // a shell, its job, and what that started; the numbers have begun again meanwhile
    const [shell, job, part, deep] = [proc(300), proc(200, { ppid: 300 }), proc(201, { ppid: 200, pgid: 200 }), proc(100, { ppid: 201 })];
    const all = [deep, job, part, shell];
    expect(ids(all, all.map((p) => own(p)))).toEqual([300, 200, 100]); // prettier-ignore
    // the job runs partly under another account: who started what is below it would see that stop
    expect(ids(all, all.map((p) => own(p, p !== part)))).toEqual([300]); // prettier-ignore
    // the command stopped its job by itself: that one stays so, and hears nothing
    const asleep = [deep, { ...job, state: 'T' }, { ...part, state: 'T' }, shell];
    expect(ids(asleep, asleep.map((p) => own(p)))).toEqual([300, 100]); // prettier-ignore
    // or a part of it, which would go on with the rest
    expect(ids([deep, { ...job, state: 'T' }, part, shell], all.map((p) => own(p)))).toEqual([300]); // prettier-ignore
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

  it('counts on a Mac the threads that could run and did not, while the processor is busy', () => {
    let lines: string | null = '';
    const mac = files({ platform: 'darwin', tool: (cmd, args) => (cmd === '/bin/ps' && args.join(' ') === '-o pid=,state= -M -p 100,102' ? lines : null) });
    const list = [...'RSR'].map((state, i) => proc(100 + i, { state, cpu: 10 }));
    const { seen } = measure(mac, list, null, 2, calm);
    const at = (cpu: number | null) => {
      const now = list.map((p) => ({ ...p, cpu: 11 }));
      const { ran, waited } = measure(mac, now, seen, 2, { ...calm, cpu, load: [99, 99, 99] });
      return [ran, waited];
    };
    // the form of `ps -M`, from the source of its ps: a line for each thread, with the header of the fields that follow
    lines =
      '            USER   PID   TT   %CPU STAT PRI     STIME     UTIME COMMAND\n  100 R    me    100 s000   40.0 R    20T   0:00.10   0:09.90 node a\n  100 S           100         0.0 S    31T   0:00.00   0:00.00\n  100 R           100        50.0 R     4T   0:00.10   0:09.90\n  102 R    me    102 s000   40.0 R    20T   0:00.10   0:09.90 R R R\n';
    expect([at(0.85), at(0.84), at(null)]).toEqual([[1.5, 1.5], [1.5, 0], [1.5, 0]]); // prettier-ignore
    // one look finds fewer than have run since the last one: the average of the looks is what counts
    lines = '  100 S\n  102 S\n';
    expect(at(1)).toEqual([1.5, -1.5]);
    expect(feel({ gets: 1, misses: 1, short: 5 }, { ran: 1.5, waited: -1.5 }, 4, 9)).toMatchObject({ misses: 0, short: null });
    // without that list a process counts once
    lines = null;
    expect(at(1)).toEqual([1.5, 0.5]);
  });

  it('tells the processor time of a tool from the shell that starts it, and passes on what the tool says', { skip: process.platform === 'win32' }, () => {
    // little work: a tool has five seconds, and on a full machine Node alone can take as long to start
    const spin = 'i=0; while [ $((i += 1)) -lt 100000 ]; do :; done; echo "a  b"; echo 7m9s >&2';
    expect(timedTool('/bin/sh', ['-c', spin])).toBe('a  b\n');
    expect(timedSeconds()).toBeGreaterThan(0.02);
    expect(timedSeconds()).toBeLessThan(5);
    expect([timedTool('/bin/sh', ['-c', 'echo 1; exit 3']), timedTool('/no/such/tool', [])]).toEqual([null, null]);
  });

  it('on a Linux without those figures takes the waiting from the load, at most what the processes that are ready did not get', () => {
    const mac = files({});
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
    expect(give(system, three, GIVES.normal, [], true)).toBeNull();
    // the oom value only goes up: a browser marks its pages by itself
    expect(Object.values(content)).toEqual(['13', '250', '300\n', '900\n']);
    content['/proc/100/autogroup'] = '/autogroup-7 nice 13\n';
    give(system, three, GIVES.critical, [GIVES.normal], true);
    expect(Object.values(content)).toEqual(['0', '0', '300\n', '900\n']);
    content['/proc/100/autogroup'] = '/autogroup-7 nice -9\n';
    give(system, three, GIVES.critical, [], true);
    expect(content['/proc/100/autogroup']).toBe('/autogroup-7 nice -9\n');
    give(system, three, GIVES.low, [], true);
    expect(content['/proc/100/autogroup']).toBe('19');
  });

  it('without sessions that share raises the nice value of every thread, lowers only what it set, and says when the system refuses that', () => {
    const values = new Map([
      [100, 0],
      [101, 19],
    ]);
    const system = files(
      {
        getNice: (id) => values.get(id)!,
        setNice: (id, nice) => {
          if (nice < values.get(id)!) throw refused();
          values.set(id, nice);
        },
      },
      { '/proc/100/task/100/x': '', '/proc/100/task/101/x': '' },
    );
    const procs = [own(proc(100))];
    expect(give(system, procs, GIVES.high, [], false)).toBeNull();
    // the thread with 19 made itself less important: that is the command's business
    expect([...values.values()]).toEqual([7, 19]);
    expect(give(system, procs, GIVES.normal, [GIVES.high], false)).toBeNull();
    expect([...values.values()]).toEqual([13, 19]);
    expect(give(system, procs, GIVES.critical, [GIVES.normal], false)).toBe('a larger share again needs administrator rights');
    expect([...values.values()]).toEqual([13, 19]);
  });

  it('changes a session through another of its processes when one has ended or is closed to others, as ssh-agent is', () => {
    let nice = 0;
    const system = files({
      file: (p) => {
        if (p.endsWith('/oom_score_adj')) return '0\n';
        if (p !== '/proc/100/autogroup') return `/autogroup-7 nice ${nice}\n`;
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
      write: (p, value) => {
        if (p.endsWith('/oom_score_adj')) return;
        if (p === '/proc/101/autogroup') throw Object.assign(new Error('closed'), { code: 'EACCES' });
        nice = Number(value);
      },
    });
    const three = [100, 101, 102].map((pid) => own(proc(pid, { sid: 100 })));
    expect([give(system, three, GIVES.low, [], true), nice]).toEqual([null, 19]);
    expect([give(system, three, GIVES.critical, [GIVES.low], true), nice]).toEqual([null, 0]);
    // only the closed one is left
    expect(give(system, three.slice(0, 2), GIVES.low, [], true)).toBeNull();
    nice = 19;
    expect([give(system, three.slice(0, 2), GIVES.critical, [], true), nice]).toEqual(['a larger share again needs administrator rights', 19]);
  });

  it('goes no lower with the order of memory than the system lets it: what somebody with rights gave the program is what it had', () => {
    // Linux keeps the last value that such a one wrote as the lowest for all others (oom_score_adj_min); systemd gives many programs 100 to 300
    for (const [least, end] of [
      [0, 0],
      [100, 100],
      [201, 201],
      [499, 499],
    ]) {
      const content: Record<string, string> = { '/proc/100/oom_score_adj': `${least}\n` };
      const write = (p: string, text: string) => {
        if (Number(text) < least!) throw Object.assign(new Error('no'), { code: 'EACCES' });
        content[p] = `${text}\n`;
      };
      const system = files({ write }, content);
      expect(give(system, [own(proc(100))], GIVES.low, [], true)).toBeNull();
      expect(content['/proc/100/oom_score_adj']).toBe('500\n');
      expect(give(system, [own(proc(100))], GIVES.critical, [GIVES.low], true)).toBeNull();
      expect(Number(content['/proc/100/oom_score_adj'])).toBe(end);
    }
  });

  it('leaves the processes of another account alone, and one that has ended', () => {
    const touched: string[] = [];
    const system = files(
      { write: (p) => touched.push(p), setNice: (id) => touched.push(String(id)) },
      { '/proc/100/autogroup': 'x nice 0', '/proc/100/oom_score_adj': '0', '/proc/100/task/100/x': '' },
    );
    for (const autogroup of [true, false]) give(system, [own(proc(100), false), own(proc(100), null)], GIVES.low, [], autogroup);
    expect(touched).toEqual([]);
    // one that this account started, but that has the rights of another one (sudo) or could take them back, is not its own
    const rules = [{ name: 'a', priority: 'low' as const, folders: ['/a'] }];
    const mine = ['1000\t1000\t1000\t1000', '1000\t0\t0\t0', '1000\t1000\t0\t1000', '0\t1000\t1000\t1000'].map((uids) => {
      const at = files({ link: () => '/a' }, { '/proc/100/status': `Name:\tx\nUid:\t${uids}\nGid:\t1000\t1000\t1000\t1000\n` });
      return familiesOf(at, [proc(100)], rules, new Set())[0]!.length;
    });
    expect(mine).toEqual([1, 0, 0, 0]);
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
    ...{ gets: 0, misses: 0, wants: 0, short: null, held: null, freed: null, calm: null, back: null, before: [], sessions: [[100, 1000]], groups: [], note: null },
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
  const seenBy = (t: Task, list: Process[], times = TIMES, over: Partial<System> = {}) => {
    const { dir, registry } = here();
    registry.write(t);
    const sent: [number, NodeJS.Signals | 0][] = [];
    const content = Object.fromEntries(list.map((p) => [`/proc/${p.pid}/stat`, `${p.pid} (x) ${p.state} ${p.ppid} ${p.pgid} ${p.sid} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${p.start} 0`]));
    const { tasks } = look(files({ kill: (pid, signal) => sent.push([pid, signal]), ...over }, content), registry, 1e6, times);
    return { sent, tasks: tasks.length, left: fs.readdirSync(dir).length };
  };
  const me = proc(50, { start: 500 });
  const held = blank({ state: 'held', held: 1e6 - 5000, groups: [[100, 1000], [102, 1020]], holder: [60, 600] }); // prettier-ignore

  it('lets go of a held task whose `run` has ended, however it ended, and forgets it', () => {
    const go = { sent: [[-102, 'SIGCONT'], [-100, 'SIGCONT']], tasks: 0, left: 0 }; // prettier-ignore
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
    expect(seenBy(long, [me, proc(60), proc(100), proc(102)])).toMatchObject({ tasks: 1, sent: [[-102, 'SIGCONT'], [-100, 'SIGCONT']] }); // prettier-ignore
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
    // the command that looks may belong to a lane itself: this program, or the shell above it
    const mine = [40, 50].map((pid) => Object.assign(world.procs.get(pid)!, { nice: 19, oom: 500 }));
    const t = registry.read().tasks[0]!;
    registry.write({ ...t, sessions: [...t.sessions, ...mine.map((p) => [p.pid, p.start] as [number, number])] });
    const s = status({ rules: null }, deps);
    await pass(world, 3);
    expect((await s).tasks).toEqual([]);
    expect([lane, ...mine].map((p) => [p.nice, p.oom])).toEqual([[0, 0], [0, 0], [0, 0]]); // prettier-ignore
    expect(registry.read().tasks).toEqual([]);
  });

  /** What a killed `manage`, or one that ends, is to leave alone: a program with values of its own, which one of a rule started. */
  const byHand = { cwd: '/home', nice: 10, oom: 500 };

  it.each(['goes on', 'was killed'])('gives nothing to a program that it never managed, though one of a rule started it, but takes back what such a one took over: `manage` %s', async (how) => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a' });
    const own = world.add({ ppid: lane.pid, ...byHand });
    const values = (...ps: Sim[]) => ps.map((p) => [p.nice, p.oom]);
    const code = manage({ rules: file, minutes: 1 }, deps);
    await pass(world, 10);
    // begun since the last look, elsewhere, in a session of its own: it has the place in the order of memory of the one that started
    // it, and gave itself less of the processor at once
    const born = () => world.add({ ppid: lane.pid, cwd: '/home', oom: lane.oom, nice: 5 });
    const early = born();
    await pass(world, 5);
    expect(values(lane, own, early)).toEqual([[19, 500], [10, 500], [5, 0]]); // prettier-ignore
    // what somebody gives it later is not a matter of `manage` either
    Object.assign(early, byHand);
    if (how === 'was killed') {
      const files = registry.read().tasks;
      await pass(world, 50);
      await code;
      // as it was when it was killed; the lane has gone on since
      Object.assign(lane, { nice: 19, oom: 500 });
      for (const t of files) registry.write({ ...t, holder: [77, t.holder[1]] });
      const [late, build] = [born(), born()];
      Object.assign(build, { nice: 19 });
      registry.write({ ...EMPTY, id: '00000002', kind: 'run', name: 'build', priority: 'low', holder: [40, world.procs.get(40)!.start], sessions: [[build.pid, build.start]] } as unknown as Task);
      look(world, registry, Date.now());
      // `build` has a `power run` that looks after it
      expect(values(lane, own, early, late, build)).toEqual([[0, 0], [10, 500], [10, 500], [5, 0], [19, 500]]); // prettier-ignore
      return expect(registry.read().tasks.map((t) => t.name)).toEqual(['build']);
    }
    lane.cwd = '/home';
    await pass(world, 5);
    expect(values(lane, own, early)).toEqual([[0, 0], [10, 500], [10, 500]]); // prettier-ignore
    lane.cwd = '/work/co-a';
    await pass(world, 28);
    const late = born();
    await pass(world, 15);
    expect(await code).toBe(0);
    expect(values(lane, own, early, late)).toEqual([[0, 0], [10, 500], [10, 500], [5, 0]]); // prettier-ignore
  });

  it.each([1, -1])('knows what a program of a rule started since the last look also when the clock is set by %d h meanwhile', async (hours) => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    let set = 0;
    world.clock = () => Math.floor((Date.now() - set) / 10);
    const lane = world.add({ cwd: '/work/co-a' });
    let code: number | null = null;
    void manage({ rules: file, minutes: 1 }, deps).then((c) => (code = c));
    await pass(world, 10);
    // one that somebody gave values of its own after it was seen
    const own = world.add({ ppid: lane.pid, cwd: '/home' });
    await pass(world, 5);
    Object.assign(own, byHand);
    set = hours * 3_600_000;
    vi.setSystemTime(Date.now() + set);
    await pass(world, 10);
    const born = [0, 1].map(() => world.add({ ppid: lane.pid, cwd: '/home', oom: lane.oom }));
    await pass(world, 5);
    expect([born[0]!.oom, born[1]!.oom, own.oom, code]).toEqual([0, 0, 500, null]);
    // in the same hundredth of a second as the youngest one that the last look has seen
    const start = Math.max(...[...world.procs.values()].map((p) => p.start));
    const last = world.add({ ppid: lane.pid, cwd: '/home', oom: lane.oom, start });
    // `--for` does not follow the clock either
    await pass(world, 40);
    expect([code, last.oom, lane.oom, own.oom, registry.read().tasks]).toEqual([0, 0, 0, 500, []]);
  });

  it('at its end also gives it to a program that began while it gave it to others, and to one that such a one starts', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, JSON.stringify(['a', 'b'].map((name) => ({ name, priority: 'low', folders: [`/work/${name}`] }))));
    const [a, b] = ['a', 'b'].map((name) => world.add({ cwd: `/work/${name}` })) as [Sim, Sim];
    const code = manage({ rules: file, minutes: 0.1 }, deps);
    await pass(world, 4);
    expect([a.oom, b.oom]).toEqual([500, 500]);
    // each time one of them gets its share back, somebody that still has the smaller one starts another
    const { write } = world;
    const born: Sim[] = [];
    world.write = (name, value) => {
      const by = [b, ...born].filter((p) => p.oom === 500).pop();
      if (value === '0' && name.endsWith('/oom_score_adj') && by && born.length < 3) born.push(world.add({ ppid: by.pid, sid: b.sid, oom: 500 }));
      write(name, value);
    };
    await pass(world, 5);
    expect([await code, registry.read().tasks]).toEqual([0, []]);
    expect([a, b, ...born].map((p) => p.oom)).toEqual([0, 0, 0, 0, 0]);
  });

  it('ends also when a program of a rule starts one after the other', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a' });
    const code = manage({ rules: file, minutes: 0.1 }, deps);
    await pass(world, 4);
    const { write } = world;
    const born: Sim[] = [];
    world.write = (name, value) => {
      if (value === '0' && name.endsWith('/oom_score_adj') && born.length < 100) born.push(world.add({ ppid: lane.pid, sid: lane.sid, oom: 500 }));
      write(name, value);
    };
    await pass(world, 5);
    expect([await code, registry.read().tasks]).toEqual([0, []]);
    expect(born.length).toBeLessThan(10);
  });

  it('gives the programs of a rule their new share when `set` makes it more important', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a' });
    const code = manage({ rules: file, minutes: 0.5 }, deps);
    await pass(world, 5);
    expect([lane.nice, lane.oom]).toEqual([19, 500]);
    registry.wish(registry.read().tasks.find((t) => t.sessions.length)!.id, 'high');
    await pass(world, 5);
    expect([lane.nice, lane.oom]).toEqual([7, 100]);
    await pass(world, 30);
    expect([await code, lane.nice, lane.oom]).toEqual([0, 0, 0]);
  });

  /** Two lanes under a rule of low priority, one of them with a nice value of its own, on a machine without autogroup. */
  const onlyNice = (may?: (pid: number) => boolean) => {
    const s = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lanes = [s.world.add({ cwd: '/work/co-a', wants: 2 }), s.world.add({ cwd: '/work/co-b', nice: 5 })];
    withoutAutogroup(s.world, may);
    return { ...s, file, lanes, nice: () => lanes.map((p) => p.nice), oom: () => lanes.map((p) => p.oom) };
  };

  it('does not lower a share that this account could not give back, says so, and looks after the turn and the memory', async () => {
    const { world, deps, registry, said, file, lanes, nice, oom } = onlyNice();
    const code = manage({ rules: file, minutes: 1 }, deps);
    await pass(world, 20);
    expect([nice(), oom()]).toEqual([[0, 5], [500, 500]]); // prettier-ignore
    expect(said).toEqual(['the programs of the rules keep the share they have: only nice values count here, and this account could not lower one again']);
    for (const rules of [null, file]) {
      const s = status({ rules }, deps);
      await pass(world, 3);
      const lane = (await s).tasks.filter((t) => t.name === 'lanes');
      expect(lane.map((t) => [t.share, t.why])).toEqual(lane.map(() => [{ nice: 0, oom: 500 }, 'keeps the share it has: this account could not give it back']));
      expect(lane).toHaveLength(rules === null ? 1 : 2);
    }
    // the trial of what this account may do leaves nothing behind
    expect(world.procs.get(50)!.nice).toBe(0);
    await pass(world, 40);
    expect(await code).toBe(0);
    expect([nice(), oom(), said.length, registry.read().tasks]).toEqual([[0, 5], [0, 0], 1, []]); // prettier-ignore
    expect(lanes.every((p) => !p.stopped)).toBe(true);
  });

  it('lowers it where this account may give it back, and then does so', async () => {
    const { world, deps, said, file, nice } = onlyNice(() => true);
    const code = manage({ rules: file, minutes: 0.5 }, deps);
    await pass(world, 10);
    expect([nice(), world.procs.get(50)!.nice]).toEqual([[19, 19], 0]);
    await pass(world, 25);
    expect([await code, nice(), said]).toEqual([0, [0, 0], []]);
  });

  it('says at its end which programs keep a smaller share, should the system not let them have it back', async () => {
    // this account may lower its own nice value, but not that of the first lane, whose limits are others
    const { world, deps, said, file, lanes, nice } = onlyNice((pid) => pid !== lanes[0]!.pid);
    const code = manage({ rules: file, minutes: 0.5 }, deps);
    await pass(world, 35);
    expect([await code, nice(), said]).toEqual([0, [19, 0], ['"lanes" (low) keeps a smaller share: a larger share again needs administrator rights']]);
  });

  // regression: with the time of --for over by then, a signal that ended a message was forgotten
  it.each([
    ['a share that stays', /^the programs of the rules keep the share they have/],
    ['a look that failed', /^one look failed \(ENOSPC\)$/],
  ])('ends with the signal that ends its message about %s, also when its time is over', async (about, line) => {
    const { world, deps, registry, said, file } = onlyNice();
    const { write } = registry;
    let writes = 0;
    if (about.includes('failed'))
      registry.write = (t) => {
        // the first two say that it is there, the third is of its first look
        if (++writes === 3) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        write(t);
      };
    // nobody reads it
    const say = async (text: string) => {
      said.push(text);
      await new Promise((done) => setTimeout(done, 10_000));
      process.emit('SIGTERM', 'SIGTERM');
    };
    const code = manage({ rules: file, minutes: 0.1 }, { ...deps, say });
    await pass(world, 15);
    expect([await code, said, registry.read().tasks]).toEqual([143, [expect.stringMatching(line)], []]);
  });

  // regression: each of them had a message of its own, and a signal ended only the first of those that nobody read
  it('says in one message which programs of two rules keep a smaller share', async () => {
    const { world, deps, said, file } = onlyNice((pid) => pid === 50);
    fs.writeFileSync(file, text.replace('critical', 'high'));
    world.add({ cwd: '/work/loco' });
    const code = manage({ rules: file, minutes: 0.1 }, deps);
    await pass(world, 10);
    const why = 'keeps a smaller share: a larger share again needs administrator rights';
    expect([await code, said]).toEqual([0, [`"walk" (high) ${why}\npower: "lanes" (low) ${why}`]]);
  });

  it.each(['with autogroup', 'without it'])('gives a program its share back that works somewhere else by now, or for another rule: %s', async (how) => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    if (how === 'without it') withoutAutogroup(world, () => true);
    const [left, moved, lane] = [0, 1, 2].map(() => world.add({ cwd: '/work/co-a' }));
    const all = () => [left, moved, lane].map((p) => [p!.nice, p!.oom]);
    const code = manage({ rules: file, minutes: 1 }, deps);
    await pass(world, 10);
    expect(all()).toEqual([[19, 500], [19, 500], [19, 500]]); // prettier-ignore
    [left!.cwd, moved!.cwd] = ['/home', '/work/loco'];
    await pass(world, 10);
    expect(all()).toEqual([[0, 0], [0, 0], [19, 500]]); // prettier-ignore
    expect(registry.read().tasks.map((t) => t.sessions.length)).toEqual([1, 1]);
    await pass(world, 45);
    expect([await code, all()]).toEqual([0, [[0, 0], [0, 0], [0, 0]]]); // prettier-ignore
  });

  /** An account without rights: Linux takes one new value of a session in a while from it, on the whole machine, and refuses the rest. */
  const oneAtATime = (world: World, ms: number) => {
    const { write } = world;
    let next = 0;
    world.write = (name, value) => {
      // the clock of the test, and the real one, which alone goes on while a program waits
      const now = Date.now() + Number(process.hrtime.bigint()) / 1e6;
      if (name.endsWith('/autogroup')) {
        if (now < next) throw Object.assign(new Error('later'), { code: 'EAGAIN' });
        next = now + ms;
      }
      write(name, value);
    };
  };

  it('gives every session its share back, though Linux takes one in a tenth of a second from an ordinary account', async () => {
    const { world, deps, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lanes = Array.from({ length: 5 }, () => world.add({ cwd: '/work/co-a' }));
    oneAtATime(world, 50);
    const code = manage({ rules: file, minutes: 0.5 }, deps);
    await pass(world, 20);
    expect(lanes.map((p) => p.nice)).toEqual(lanes.map(() => 19));
    await pass(world, 12);
    expect([await code, lanes.map((p) => p.nice), registry.read().tasks]).toEqual([0, lanes.map(() => 0), []]);
    // the same after one that was killed
    for (const p of lanes) p.nice = 19;
    registry.write({ ...JSON.parse(JSON.stringify(EMPTY)), name: 'lanes', priority: 'low', holder: [77, 1], sessions: lanes.map((p) => [p.pid, p.start]) } as Task);
    look(world, registry, Date.now());
    expect([lanes.map((p) => p.nice), registry.read().tasks]).toEqual([lanes.map(() => 0), []]);
  });

  it('gives the others their share back also when one session is closed to everybody', async () => {
    const { world, deps, said } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const [closed, ...lanes] = Array.from({ length: 4 }, () => world.add({ cwd: '/work/co-a' }));
    oneAtATime(world, 50);
    const code = manage({ rules: file, minutes: 0.5 }, deps);
    await pass(world, 20);
    const { write } = world;
    world.write = (name, value) => {
      if (name === `/proc/${closed!.pid}/autogroup`) throw Object.assign(new Error('closed'), { code: 'EACCES' });
      write(name, value);
    };
    await pass(world, 12);
    expect([await code, closed!.nice, lanes.map((p) => p.nice)]).toEqual([0, 19, [0, 0, 0]]);
    expect(said).toEqual(['"lanes" (low) keeps a smaller share: a larger share again needs administrator rights']);
  });

  it('leaves the file of `manage` to the next power command while the system still refuses a share', async () => {
    const { world, deps, said, registry } = simulated();
    const file = path.join(folder(), 'rules.json');
    fs.writeFileSync(file, text);
    const lane = world.add({ cwd: '/work/co-a' });
    const code = manage({ rules: file, minutes: 0.1 }, deps);
    await pass(world, 3);
    const { write } = world;
    world.write = () => {
      throw Object.assign(new Error('later'), { code: 'EAGAIN' });
    };
    await pass(world, 5);
    const left = registry.read().tasks;
    expect([await code, lane.nice, left.map((t) => t.name), said]).toEqual([0, 19, ['lanes'], [expect.stringMatching(/^"lanes" \(low\) keeps a smaller share: Linux changes one session/)]]); // prettier-ignore
    // the same for one that was killed
    registry.write({ ...left[0]!, holder: [77, 1] });
    look(world, registry, Date.now());
    expect([lane.nice, registry.read().tasks.length]).toEqual([19, 1]);
    world.write = write;
    look(deps.system, registry, Date.now());
    expect([lane.nice, registry.read().tasks.length]).toEqual([0, 0]);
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
    // root is the usual account of a container: only on a Mac is it worth a word
    world.uid = 0;
    const root = status({ rules: null }, deps);
    await pass(world, 2);
    expect((await root).administrator).toBe(false);
  });

  it('says that it reads the folders on Linux only', async () => {
    await expect(manage({ rules: 'x', minutes: 1 }, { system: files({ platform: 'darwin' }), registry: openRegistry({ uid, dir: path.join(folder(), 'r') }) })).rejects.toThrow(/on Linux only/);
  });
});
/** The file of a rule, before its name, priority and sessions. */
const EMPTY = {
  ...{ v: 1, id: '0000abcd', kind: 'rule', as: null, state: 'running', since: 1, beat: 1, started: 0, asked: null, used: 0, pausable: false, gets: 0, misses: 0, wants: 0 },
  ...{ short: null, held: null, freed: null, calm: null, back: null, before: [], groups: [], note: null },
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

  elsewhere('prints all that was asked for, also into a pipe that takes little at once', async () => {
    let [out, calls] = ['', 0];
    const { world, registry } = simulated();
    registry.write({ ...EMPTY, id: '00000001', name: 'build', priority: 'high', holder: [world.pid, world.procs.get(world.pid)!.start], beat: Date.now(), sessions: [] } as unknown as Task);
    const print = vi.spyOn(fs, 'writeSync').mockImplementation((fd, text) => {
      if (calls++ % 2) throw Object.assign(new Error('full'), { code: 'EAGAIN' });
      out += `${fd}${String(text).slice(0, 9)}`;
      return 9;
    });
    // the wish is left beside the task without a word on the way
    const code = await main(['set', 'build', 'low'], { system: world, registry: { ...registry, wish: () => {} } }).finally(() => print.mockRestore());
    expect([code, out]).toEqual([0, '1"build": 1high -> l1ow\n']);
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
  /**
   * `power` with quick looks and with a machine that has 9 GB of memory free, or 1 GB once the file `full` exists. A task counts
   * as gone long after the deadline above only, or a held command would go on in time for that reason alone.
   */
  const DRIVER = `const [{ main, TIMES }, fs] = [await import(${JSON.stringify(LIB)}), await import('node:fs')];
    const read = async ({ ms }) => {
      await new Promise((done) => setTimeout(done, ms));
      const memory = { total: 16e9, available: fs.existsSync(process.env.TMPDIR + '/full') ? 1e9 : 9.9e9, swapUsed: 0, pressure: null };
      return { at: '', platform: '', cores: 4, cpu: 0.1, load: [0, 0, 0], memory, disk: null, programs: null };
    };
    const times = { ...TIMES, slice: Number(process.env.SLICE ?? TIMES.slice), patience: Number(process.env.PATIENCE ?? TIMES.patience), tick: 50, stale: 600000, settle: 0, step: 0, calm: 100, list: 500, rest: process.platform === 'darwin' ? 0 : TIMES.rest };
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
  /** A critical task that this test pretends to look after. */
  const pretend = () => {
    const me = processes(SYSTEM).find((p) => p.pid === process.pid)!;
    registry().write({ ...EMPTY, id: '00000001', name: 'walk', priority: 'critical', holder: [me.pid, me.start], beat: Date.now(), sessions: [] } as unknown as Task);
  };
  const ASKED = ['sh', '-c', 'trap "echo asked; exit 5" TERM; echo up; i=0; while [ $((i+=1)) -lt 2000 ]; do sleep 0.05; done'];
  /** A pausable command that says when it is asked to end (and ends by itself, should a test fail), beside a critical task. */
  const held = async (command = ASKED) => {
    const run = power('run', '--priority', 'low', '--name', 'side', '--pausable', '--', ...command);
    await until('the command', () => run.out().includes('up') && registry().read().tasks[0]?.state === 'running');
    pretend();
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

  it('ends with its command, also when a look at the machine is under way', async () => {
    // each look lasts five minutes in place of two seconds
    fs.writeFileSync(path.join(tmp, 'slow.cjs'), `const at = setTimeout; globalThis.setTimeout = (act, ms) => at(act, ms >= ${TIMES.tick} ? 300_000 : ms);`);
    const child = spawn(process.execPath, ['--require', path.join(tmp, 'slow.cjs'), 'scripts/power.mjs', 'run', '--priority', 'critical', '--', process.execPath, '-e', 'process.exit(7)'], {
      env,
      stdio: 'ignore',
    });
    started.push(child);
    await until('its end', () => child.exitCode !== null || child.signalCode);
    expect(child.exitCode).toBe(7);
  });

  it.runIf(process.platform === 'linux')('says what went wrong with a file, but not where: a path names its account', () => {
    const r = spawnSync(process.execPath, ['scripts/power.mjs', 'manage', '--rules', path.join(tmp, 'rules.json')], { encoding: 'utf8', env });
    expect([r.status, r.stdout, r.stderr]).toEqual([2, '', 'power: open failed (ENOENT)\n']);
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
    else if (process.platform === 'linux') await until('its nice value', () => os.getPriority(pid) === 19);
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
      await goesOn(pid);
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

  const goesOn = (pid: number) => until('the command to go on', () => states(pid).length && !states(pid).includes('T'));

  elsewhere('lets a held command go on when its holder is stopped (Ctrl+Z)', async () => {
    const { run, pid } = await held();
    run.child.kill('SIGTSTP');
    await until('the stopped holder', () => processes(SYSTEM).find((p) => p.pid === run.child.pid)?.state === 'T');
    await goesOn(pid);
    // the others do not take it for held: they would wait for it, and let it go again and again
    expect(
      registry()
        .read()
        .tasks.find((t) => t.name === 'side'),
    ).toMatchObject({ state: 'running', held: null, groups: [] });
    run.child.kill('SIGCONT');
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
    expect(run.out()).toBe('up\nasked\n');
  });

  elsewhere('lets a held command go on when the guard is gone that would do so after the end of its holder', async () => {
    const { run, pid } = await held();
    // the other program that this `run` started
    const guard = processes(SYSTEM).find((p) => p.ppid === run.child.pid && p.pgid === p.pid && p.pid !== pid)!;
    process.kill(guard.pid, 'SIGKILL');
    await goesOn(pid);
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
  });

  elsewhere('lets a held command go on when its holder can no longer look: here its registry is gone', async () => {
    const { run, pid } = await held();
    const dir = path.join(tmp, `fae-power-${uid}`);
    fs.renameSync(dir, `${dir}-gone`);
    fs.writeFileSync(dir, '');
    await goesOn(pid);
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
    expect(run.out()).toBe('up\nasked\n');
  });

  // `script` stops itself when it hears that its command was stopped, and heard of it only when somebody read its output again
  it.runIf(process.platform === 'linux' && fs.existsSync('/usr/bin/script'))('does not hold a command under `script`, and says so', async () => {
    const run = power(
      'run',
      '--priority',
      'low',
      '--name',
      'side',
      '--pausable',
      '--',
      '/usr/bin/script',
      '-qec',
      'echo up; while [ -d "$TMPDIR" ] && [ ! -e "$TMPDIR/end" ]; do sleep 0.05; done; echo done; exit 4',
      '/dev/null',
    );
    const side = () =>
      registry()
        .read()
        .tasks.find((t) => t.name === 'side');
    await until('the command', () => run.out().includes('up') && side()?.note);
    pretend();
    fs.writeFileSync(path.join(tmp, 'full'), '');
    // it would have been held at the next look
    const { beat } = side()!;
    await until('ten looks', () => side()!.beat > beat + 500);
    expect(side()).toMatchObject({ state: 'running', pausable: false, freed: null, note: 'cannot be held: a program in it, as `script` does, stops itself when it hears of a hold' });
    fs.writeFileSync(path.join(tmp, 'end'), '');
    expect([await run.code, run.out().replaceAll('\r', '')]).toEqual([4, 'up\ndone\n']);
  });

  elsewhere('lets a held command go on when there is room again', async () => {
    const { run, pid } = await held();
    fs.rmSync(path.join(tmp, 'full'));
    await goesOn(pid);
    run.child.kill('SIGTERM');
    expect(await run.code).toBe(5);
  });

  elsewhere('holds a shell with job control eight times, and neither its output nor its exit code tells', { timeout: 60_000 }, async () => {
    env.SLICE = '0';
    const run = power('run', '--priority', 'low', '--name', 'side', '--pausable', '--', 'bash', '-c', 'set -m; while [ -d "$TMPDIR" ] && [ ! -e "$TMPDIR/end" ]; do sleep 0.3; done; echo done');
    let err = '';
    run.child.stderr!.on('data', (d) => (err += d));
    const side = () =>
      registry()
        .read()
        .tasks.find((t) => t.name === 'side');
    await until('the command', () => side()?.state === 'running' && side()!.sessions.length);
    pretend();
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(path.join(tmp, 'full'), '');
      const [pid] = await until('the hold', () => side()?.groups[0]);
      await until('the stopped command', () => stopped(pid));
      fs.rmSync(path.join(tmp, 'full'));
      await until('the end of the hold', () => side()?.state === 'running');
    }
    fs.writeFileSync(path.join(tmp, 'end'), '');
    expect([await run.code, run.out(), err]).toEqual([0, 'done\n', '']);
  });

  /**
   * `power manage` as an account without rights, for three programs of its own that it did not start: what each of them has
   * before, while and after it runs (its nice value, or that of its session). A test that runs as root gives its rights up first.
   */
  const LANES = `const [{ byAutogroup, manage, openRegistry, SYSTEM, TIMES }, fs, os, { spawn }] = [await import(${JSON.stringify(LIB)}), await import('node:fs'), await import('node:os'), await import('node:child_process')];
    if (process.getuid() === 0) (process.setgroups([]), process.setgid(65534), process.setuid(65534));
    const uid = process.getuid();
    const dir = fs.realpathSync(fs.mkdtempSync(process.env.TMPDIR + '/lanes-'));
    fs.writeFileSync(dir + '/rules.json', JSON.stringify([{ name: 'lanes', priority: 'low', folders: [dir] }]));
    const file = process.argv[1] ? (p) => (p.endsWith('/sched_autogroup_enabled') ? '0' : SYSTEM.file(p)) : SYSTEM.file;
    const system = { ...SYSTEM, uid, file };
    const lanes = [1, 2, 3].map(() => spawn('sleep', ['30'], { cwd: dir, detached: true, stdio: 'ignore' }));
    const autogroup = byAutogroup(system);
    const values = () => lanes.map(({ pid }) => (autogroup ? Number(/ nice (-?\\d+)/.exec(fs.readFileSync('/proc/' + pid + '/autogroup', 'utf8'))[1]) : os.getPriority(pid)));
    const [said, most, before] = [[], [-20, -20, -20], values()];
    const read = async ({ ms }) => {
      await new Promise((done) => setTimeout(done, ms));
      values().forEach((v, i) => (most[i] = Math.max(most[i], v)));
      // it ends once all three gave way, or it said that they do not
      if (said.length || most.every((v) => v === 19)) process.kill(process.pid, 'SIGTERM');
      return { at: '', platform: '', cores: 4, cpu: 0.1, load: [0, 0, 0], memory: { total: 16e9, available: 9e9, swapUsed: 0, pressure: null }, disk: null, programs: null };
    };
    const code = await manage({ rules: dir + '/rules.json', minutes: 1 }, { system, read, times: { ...TIMES, tick: 110 }, registry: openRegistry({ uid, dir: dir + '/registry' }), say: (line) => said.push(line) });
    console.log(JSON.stringify({ code, said, before, most, after: values() }));
    lanes.forEach((c) => c.kill('SIGKILL'));
    process.exit();`;
  it.runIf(process.platform === 'linux').each(['', 'only nice values'])('`power manage` of an ordinary account leaves no program with less than it had: %s', (how) => {
    fs.chmodSync(tmp, 0o777);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', LANES, '--', ...(how ? [how] : [])], { encoding: 'utf8', env });
    const { code, said, before, most, after } = JSON.parse(r.stdout) as { code: number; said: string[]; before: number[]; most: number[]; after: number[] };
    expect([code, r.stderr]).toEqual([143, '']);
    after.forEach((v, i) => expect(v).toBeLessThanOrEqual(before[i]!));
    // either they gave way meanwhile, or it said that they do not
    if (said.length) expect([most, said]).toEqual([before, [expect.stringContaining('only nice values count here')]]);
    else expect(most).toEqual([19, 19, 19]);
  });

  it('inside another `power run` starts its command at once: that one has waited already', async () => {
    const inner = `import(${JSON.stringify(LIB)}).then((m) => m.main(['run', '--priority', 'low', '--memory', '9999', '--', process.execPath, '-e', 'console.log(process.env.FAE_POWER_WORKERS, process.env.VITEST_MAX_WORKERS); process.exit(4)'])).then((c) => process.exit(c))`;
    const run = power('run', '--priority', 'normal', '--', process.execPath, '-e', inner);
    expect(await run.code).toBe(4);
    // half of the four cores that the driver tells, or of the fewer ones that this process may use
    const workers = Math.ceil(Math.min(4, os.availableParallelism()) / 2);
    expect(run.out()).toBe(`${workers} ${workers}\n`);
  });

  elsewhere.each([1, 2])('passes a signal on once, through %d `run`', async (levels) => {
    const count = 'let n = 0; process.on("SIGTERM", () => n++ || setTimeout(() => (console.log(`heard ${n}`), process.exit(3)), 500)); setTimeout(() => {}, 60000); console.log("up")';
    const inner = levels > 1 ? [process.execPath, path.resolve('scripts/power.mjs'), 'run', '--priority', 'low', '--'] : [];
    const run = power('run', '--priority', 'critical', '--', ...inner, process.execPath, '-e', count);
    await until('the command', () => run.out().includes('up'));
    run.child.kill('SIGTERM');
    expect([await run.code, run.out()]).toEqual([3, 'up\nheard 1\n']);
  });

  elsewhere('never opens the streams of Node: a pipe would then lose the output of everybody who shares it', { timeout: 60_000 }, () => {
    fs.writeFileSync(
      path.join(tmp, 'spy.cjs'),
      `for (const name of ['stdout', 'stderr']) {
        const { get } = Object.getOwnPropertyDescriptor(process, name);
        Object.defineProperty(process, name, { configurable: true, get() { require('node:fs').appendFileSync(process.env.TMPDIR + '/opened', name + ' '); return get.call(process); } });
      }`,
    );
    const power = (...args: string[]) => {
      const r = spawnSync(process.execPath, ['--require', path.join(tmp, 'spy.cjs'), 'scripts/power.mjs', ...args], { encoding: 'utf8', env });
      return [r.status, r.stdout.length > 0, r.stderr.length > 0, fs.existsSync(path.join(tmp, 'opened'))];
    };
    expect(power('run', '--priority', 'critical', '--', path.join(tmp, 'no-such-tool'))).toEqual([127, false, true, false]);
    expect(power('run', '--priority', 'low', '--memory', '9999', '--', 'true')).toEqual([2, false, true, false]);
    expect(power('stop')).toEqual([2, false, true, false]);
    expect(power('status')).toEqual([0, true, false, false]);
  });

  // regression: the message of one that waits made the pipe non-blocking, and the other program could not write into a full one
  it.runIf(process.platform === 'linux')('takes no output from a program that writes into the same pipe', { timeout: 60_000 }, async () => {
    fs.writeFileSync(path.join(tmp, 'full'), '');
    const both = 'exec 2>&1; (while [ ! -e "$TMPDIR/over" ]; do head -c 100000 /dev/zero || exit 1; done; echo written) & "$@"; echo "code $?"; : > "$TMPDIR/over"; wait';
    const wait = [process.execPath, '--input-type=module', '-e', DRIVER, '--', 'run', '--priority', 'low', '--name', 'side', '--wait', '0.01', '--', 'true'];
    const child = spawn('/bin/sh', ['-c', both, 'sh', ...wait], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(child);
    let [zeros, text] = [0, ''];
    // slowly, so that the pipe is full most of the time
    for await (const part of child.stdout as AsyncIterable<Buffer>) {
      const words = part.filter((b) => b !== 0);
      [zeros, text] = [zeros + part.length - words.length, text + words.toString()];
      await sleep(5);
    }
    const lines = ['power: "side" (low) waits: 0.9 GB of memory is free, and 1.5 GB have to stay free', 'power: "side": no room after 0.01 min', 'code 3', 'written'];
    expect([text, zeros % 100_000]).toEqual([lines.map((l) => `${l}\n`).join(''), 0]);
  });

  /** A pipe in the folder of the test: what reads it, which never does by itself, and what writes into it. */
  const pipe = () => {
    const name = path.join(tmp, 'pipe');
    spawnSync('mkfifo', [name]);
    const reader = fs.openSync(name, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    return { reader, writer: fs.openSync(name, 'w') };
  };
  /** The driver above with `streams` in place of its streams, in a session of its own. */
  const into = (streams: number, ...args: string[]) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', DRIVER, '--', ...args], { env, stdio: ['ignore', streams, streams], detached: true });
    started.push(child);
    return child;
  };
  const end = async (child: ChildProcess) => {
    await until('its end', () => child.exitCode !== null || child.signalCode);
    return child.exitCode ?? child.signalCode;
  };

  // regression: the message stopped the whole program until somebody read it, and with it the signals and the time of --wait
  elsewhere.each([
    ['SIGTERM', '30', 143],
    ['SIGINT', '30', 130],
    ['SIGTERM after its time', '0.01', 143],
    ['its time is over', '0.01', 3],
    ['it cannot start', '30', 127],
  ])('ends as it should also while nobody reads what it says: %s', async (how, minutes, code) => {
    if (code !== 127) fs.writeFileSync(path.join(tmp, 'full'), '');
    const { reader, writer } = pipe();
    for (const size of [4096, 1])
      try {
        for (;;) fs.writeSync(reader, Buffer.alloc(size));
      } catch (e) {
        expect(e).toMatchObject({ code: 'EAGAIN' });
      }
    // where a signal has to end it, the message would still wait
    env.PATIENCE = how.startsWith('SIG') ? '600000' : '200';
    const child = into(writer, 'run', '--priority', 'low', '--name', 'side', '--wait', minutes, '--', code === 127 ? path.join(tmp, 'no-such-tool') : 'true');
    if (how.startsWith('SIG')) {
      // it writes its task, and at once says that it waits
      await until('the task', () => registry().read().tasks.length);
      // its time began before that
      if (how.includes('after')) await sleep(Number(minutes) * 60_000);
      child.kill(how.split(' ')[0] as NodeJS.Signals);
    }
    expect(await end(child)).toBe(code);
    expect(registry().read().tasks).toEqual([]);
    // nobody is left who would still say it later
    expect(processes(SYSTEM).filter((p) => p.sid === child.pid)).toEqual([]);
    for (const fd of [reader, writer]) fs.closeSync(fd);
  });

  elsewhere('gives its exit code also when nobody can read what it says any more', async () => {
    fs.writeFileSync(path.join(tmp, 'full'), '');
    const { reader, writer } = pipe();
    fs.closeSync(reader);
    const lines: [number, string[]][] = [
      [0, ['status']],
      [2, ['set', 'nobody', 'low']],
      [2, ['stop']],
      // too long to be handed to the program that would say it
      [2, ['x'.repeat(131_000)]],
      [3, ['run', '--priority', 'low', '--wait', '0.001', '--', 'true']],
      [127, ['run', '--priority', 'critical', '--', path.join(tmp, 'no-such-tool')]],
    ];
    for (const [code, line] of lines) {
      if (code === 127) fs.rmSync(path.join(tmp, 'full'));
      expect(await end(into(writer, ...line)), line.join(' ').slice(0, 40)).toBe(code);
    }
    fs.closeSync(writer);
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

  onMac('puts a command and what it started into the background, and takes both out again, also when its `run` was killed', { timeout: 120_000 }, async () => {
    const spin = `const end = Date.now() + 90_000;
      if (process.argv[1]) process.stdout.write(process.pid + ' ' + require('node:child_process').spawn(process.execPath, ['-e', process.argv[1]], { stdio: 'ignore' }).pid);
      while (Date.now() < end);`;
    const run = power('run', '--priority', 'low', '--name', 'side', '--', process.execPath, '-e', spin, spin);
    const [pid, child] = await until('the command', () => /^(\d+) (\d+)$/.exec(run.out())?.slice(1).map(Number));
    const behind = () => processes(SYSTEM).flatMap((p) => (p.pid === pid || p.pid === child ? [p.pri! <= 4] : []));
    const walk = { ...EMPTY, id: '00000001', kind: 'run', name: 'walk', priority: 'critical', gets: 1, misses: 2, wants: 3, sessions: [] };
    const hungry = () => {
      const me = processes(SYSTEM).find((p) => p.pid === process.pid)!;
      registry().write({ ...walk, holder: [me.pid, me.start], beat: Date.now(), short: Date.now() - 20_000 } as unknown as Task);
    };
    try {
      hungry();
      await until('the background', () => behind().join() === 'true,true');
      registry().remove('00000001');
      await until('the end of it', () => behind().join() === 'false,false');
      hungry();
      await until('the background again', () => behind().join() === 'true,true');
      run.child.kill('SIGKILL');
      await run.code;
      expect(await power('set', 'side', 'low').code).toBe(2);
      await until('the end of it, from the next power command', () => behind().join() === 'false,false');
    } finally {
      process.kill(-pid!, 'SIGKILL');
    }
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
