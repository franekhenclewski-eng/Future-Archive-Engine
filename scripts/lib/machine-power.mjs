/**
 * Hands the power of this machine out to tasks by priority (docs/DEVELOPMENT.md, "Power by priority"). What the machine
 * has, and when it is full, comes from machine-load.mjs; this module decides who gets it. Node only, no dependency, Linux,
 * macOS (not tested on a Mac: tests imitate one) and Windows, no administrator rights.
 *
 * There is no central service. Every `power run` looks after the one command it started: it writes what the command gets
 * and misses into a folder that all of them read, computes the same plan as the others (`decide`, a pure function) and
 * applies its own row of it. When one of them dies, nobody has to take over.
 *
 * It never ends a program, it holds only what was started with --pausable, and what it writes and prints are names,
 * never command lines, folders or accounts.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { between, GB, LIMITS, parseStatSeconds, parseWindows, POWERSHELL, powershell, readLoad, SYSTEM as LOAD_SYSTEM, toolOptions, verdict, WINDOWS_TOOLS, windowsQuery } from './machine-load.mjs';

/** From the least to the most important. */
export const PRIORITIES = ['low', 'normal', 'high', 'critical'];
const CRITICAL = PRIORITIES.length - 1;

/**
 * What a priority gives. `nice`: 0 is the full share of the processor, and each step has about four times the share of the
 * next (the kernel's weights are 1024, 215, 56 and 15), so a low task beside a critical one gets 1.5 % and an idle machine
 * whole. Never below 0: that needs administrator rights. `oom`: how much earlier Linux ends it when memory has run out (per
 * mille of the memory). `cores`: the part of the cores its parallel workers are counted for. macOS and Windows have shares of
 * their own in place of `nice` (below).
 */
export const GIVES = {
  critical: { nice: 0, oom: 0, cores: 1 },
  high: { nice: 7, oom: 100, cores: 0.75 },
  normal: { nice: 13, oom: 250, cores: 0.5 },
  low: { nice: 19, oom: 500, cores: 0.25 },
};

/**
 * Milliseconds. `tick`: from one look to the next. `stale`: a task whose `run` has not written for so long does not count
 * (it was stopped). `settle`: how long a new task has before others are judged by what it takes. `hungry`: how long a task
 * must miss much before a less important one is held. `step`: between two holds, and between two that go on. `calm`: how long
 * there must be room before a held task goes on. `hold`: the longest hold; `slice`: how long it then runs at least. `still`: how
 * long its programs may take to stand still, or the hold is given up. `patience`: how long a message waits for somebody who reads
 * it. `list`: how long a command runs on Windows before its processes are listed for the first time. `rest` is a factor: where a
 * look needs tools of the system (macOS, Windows), they rest that many times as long as they took; 100 is one per cent of a core.
 */
export const TIMES = { list: 10_000, tick: 2000, stale: 15_000, settle: 5000, hungry: 10_000, step: 10_000, calm: 10_000, hold: 300_000, slice: 30_000, still: 10_000, patience: 5000, rest: 100 };

const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const gb = (bytes) => `${round(bytes / GB)} GB`;
const quiet = (f) => {
  try {
    return f();
  } catch {
    return null;
  }
};

/**
 * Prints what was asked for, without process.stdout: when Node opens that on a pipe, the pipe refuses what does not fit from then on,
 * for everybody who writes into it, and a command beside this one would lose output. Node on Windows leaves a pipe as it is, and only it
 * writes every letter to the console there.
 */
function print(line) {
  if (process.platform === 'win32') return console.log(line);
  for (let left = Buffer.from(`${line}\n`); left.length;)
    try {
      left = left.subarray(fs.writeSync(1, left));
    } catch (e) {
      // somebody else opened it so, as npm does, and it is full; any other error: nobody reads it
      if (e.code !== 'EAGAIN') return;
      pause(10);
    }
}

/**
 * Says something on 2, through a small program of its own. The system stops whoever writes into a full pipe or a paused terminal until
 * somebody reads there, and this one has signals to hear and a time to keep. When a signal comes, or nobody reads for `ms`, the message
 * is lost. Resolves when it is over. For the same reason as above, process.stderr stays closed.
 */
const tell = (line, ms = TIMES.patience) =>
  new Promise((done) => {
    const [file, ...args] = process.platform === 'win32' ? [process.execPath, '-e', 'console.log(process.argv[1])', '--', line] : ['/bin/sh', '-c', 'printf "%s\\n" "$1"', 'sh', line];
    // without the memory for another program it throws
    const teller = quiet(() => spawn(file, args, { stdio: ['ignore', 2, 'ignore'], timeout: ms, killSignal: 'SIGKILL' }));
    if (!teller) return done();
    const off = onSignals(() => teller.kill('SIGKILL'));
    const over = () => done(off());
    teller.on('error', over).on('exit', over);
  });

const rest = (ms) => new Promise((done) => setTimeout(done, ms));
/** The same for all of this program. */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------------------------------------------------------------------------------------------------------------------
// The decisions: pure functions
// ---------------------------------------------------------------------------------------------------------------------

/**
 * What a task got and missed, from its last look on: `ran` and `waited` are cores. A thread that waits while the task's own
 * threads fill every core misses nothing, so a task never misses more than the rest of the machine. `short` is since when it
 * misses much (a quarter of what it wants), until it misses little (a tenth): between the two nothing changes.
 */
export function feel(task, { ran, waited }, cores, now) {
  const gets = (task.gets + ran) / 2;
  // below 0: a sample that was too low, where only samples tell the waiting (`measure`)
  const misses = Math.max(0, (task.misses + Math.min(waited, Math.max(0, cores - ran))) / 2);
  const wants = gets + misses;
  const short = misses >= Math.max(0.25, wants / 4) ? (task.short ?? now) : misses < Math.max(0.1, wants / 10) ? null : task.short;
  return { gets, misses, wants, short };
}

/** The memory that has to stay free: with less the load monitor calls a machine overloaded. */
const RESERVE = LIMITS.memoryFreeGb.overloaded * GB;
/** What a started task asked for and has not used yet. */
const claim = (t) => (t.state === 'waiting' ? 0 : Math.max(0, (t.asked ?? 0) - t.used));
/** The free memory that nobody has asked for: the claims of tasks beside `x` are spoken for. */
const unspoken = (available, tasks, x) => (available === null ? null : tasks.reduce((sum, t) => (t.id === x.id ? sum : sum - claim(t)), available));

/** The parallel workers a new command is told to use: 1 GB of memory for each, as LIMITS counts a render worker. */
export function workersFor({ priority, cores, free, asked }) {
  const memory = asked ?? (free === null ? Infinity : free - RESERVE);
  return Math.max(1, Math.min(Math.ceil(cores * GIVES[priority].cores), Math.floor(memory / GB)));
}

/**
 * The plan: for every task what it does now (`start`, `wait`, `run`, `hold`), its share and why. All that it remembers is
 * in the tasks themselves (`short`, `held`, `freed`, `calm`, `back`), so that every `run` comes to the same plan.
 *
 * The verdict of machine-load.mjs is asked for each part on its own, with two corrections. What less important tasks take of
 * the processor does not count: their shares give it up. And the load average is left out: it remembers the last minute, so
 * that the next task would wait before an idle machine; two looks at the processor in a row take its place.
 *
 * `background` (macOS): the only share there that can be taken and given back is to be in the background or not (`back`).
 * `forGood` (Linux): a share that is taken cannot be given back (`takesForGood`), so programs that something else started keep theirs,
 * and with them every command that is more important than one of those.
 */
export function decide({ tasks, reading, now, times = TIMES, background = false, forGood = false }) {
  const { cores } = reading;
  // a time that lies ahead by more than `ms` (the clock was set back) counts as long ago
  const within = (at, ms) => at !== null && Math.abs(now - at) < ms;
  const rank = (t) => Math.max(PRIORITIES.indexOf(t.priority), PRIORITIES.indexOf(t.as));
  const all = [...tasks].sort((a, b) => rank(b) - rank(a) || a.since - b.since || (a.id < b.id ? -1 : 1));
  const live = all.filter((t) => within(t.beat, times.stale));
  const up = live.filter((t) => t.state === 'running');
  const judge = (part) => verdict({ cores, cpu: 0, load: [0, 0, 0], memory: { total: 0, available: Infinity, swapUsed: null, pressure: null }, disk: null, ...part });
  const { available } = reading.memory;
  const memory = judge({ memory: reading.memory }).level;
  // a system can say itself that memory is short, however much is free
  const pressed = reading.memory.pressure === 'critical' ? 'memory pressure: critical' : null;
  const little = pressed ?? `${gb(available)} of memory is left`;
  const misses = (t) => `"${t.name}" (${t.priority}) misses ${round(t.misses)} cores`;
  /** Whether nobody can see yet what a task takes, of the processor and of the memory. */
  const fresh = (t) => t.state === 'starting' || (t.state === 'running' && within(t.started, times.settle));

  /** What keeps a waiting task from starting: what it is about, and the words for it. null: nothing. */
  const obstacle = (x) => {
    const others = live.filter((t) => t !== x);
    const ahead = others.find((t) => (t.state === 'waiting' || t.state === 'starting') && rank(t) > rank(x));
    if (ahead) return [ahead.id, `"${ahead.name}" (${ahead.priority}) goes first`];
    // of all tasks, also of one that is held or whose `run` is stopped: their programs are there
    const free = unspoken(available, all, x);
    const left = judge({ memory: { ...reading.memory, available: free === null ? null : free - (x.asked ?? 0) } }).level;
    const there = free === null ? 'the memory is not measured' : `${gb(Math.max(0, free))} of memory is free`;
    if (left === 'overloaded') {
      if (pressed) return ['memory', pressed];
      const most = all.filter((t) => t !== x).reduce((a, t) => (a && claim(a) >= claim(t) ? a : t), null);
      return [
        'memory',
        `${x.asked === null ? '' : `asks for ${gb(x.asked)}, `}${there}${most && claim(most) ? ` beside what "${most.name}" (${most.priority}) asked for` : ''}, and ${gb(RESERVE)} have to stay free`,
      ];
    }
    if (left === 'busy' && x.asked === null) {
      // all but the last reserve may be used, but not by two equals of which nobody knows what they will need: on a small computer,
      // which never has the room of a heavy job, they run one after the other. A less important one, which may never end, keeps
      // nobody waiting for longer than it takes to show what it uses, and a critical one not even for that
      const unknown = all.filter((t) => t !== x && t.kind === 'run' && t.state !== 'waiting' && t.asked === null);
      const first = unknown.find((t) => rank(t) >= rank(x));
      if (first) return [`memory ${first.id}`, `${there}, and "${first.name}" (${first.priority}) did not say what it needs: one after the other, unless one of them says --memory`];
      const young = rank(x) < CRITICAL && unknown.find(fresh);
      if (young) return [young.id, `"${young.name}" has just started`];
    }
    const disk = judge({ disk: reading.disk });
    if (disk.level === 'overloaded' || (disk.level === 'busy' && rank(x) < CRITICAL)) return ['disk', disk.reasons.join('; ')];
    // of equals that could start, the first one does, at its next look; an equal that cannot start keeps nobody waiting
    const next = others.find((t) => t.state === 'waiting' && t.calm !== null && rank(t) === rank(x) && all.indexOf(t) < all.indexOf(x));
    if (next) return [next.id, `"${next.name}" is next`];
    const hungry = others.find((t) => t.state === 'running' && t.short !== null && rank(t) > rank(x));
    if (hungry) return [hungry.id, misses(hungry)];
    const young = others.find((t) => rank(t) >= rank(x) && fresh(t));
    if (young) return [young.id, `"${young.name}" has just started`];
    if (rank(x) === CRITICAL) return null;
    const less = up.reduce((sum, t) => (rank(t) < rank(x) ? sum + t.gets : sum), 0);
    const cpu = judge({ cpu: reading.cpu === null ? null : Math.max(0, reading.cpu - less / cores) });
    return cpu.level === 'room' ? null : ['processor', cpu.reasons.join('; ')];
  };

  // least important first, and of equals the one that came last: it loses the least
  const backwards = [...all].reverse();
  const held = all.filter((t) => t.state === 'held');
  const above = (x) => up.filter((t) => t !== x && rank(t) > rank(x));
  const beside = (x) => up.some((t) => t !== x && rank(t) >= rank(x));
  /** Why a running task would have to be held now, or null. A task that takes next to nothing gives nothing by being held. */
  const takes = (x) => {
    if (!x.pausable || x.kind !== 'run' || !up.includes(x)) return null;
    if (memory === 'overloaded' && beside(x)) return little;
    const hungry = above(x).find((t) => t.short !== null && !within(t.short, times.hungry));
    return hungry && x.gets >= 0.1 ? misses(hungry) : null;
  };
  const holdNext = all.some((t) => within(t.held, times.step)) ? undefined : backwards.find(takes);
  // not one whose `run` was stopped: nobody would let it go
  const freeNext = all.some((t) => within(t.freed, times.step)) ? undefined : held.find((t) => live.includes(t));

  const idle = reading.cpu === null ? 0 : (1 - reading.cpu) * cores;
  /** What still keeps a task down that gave way and could get `room` cores otherwise, or null. */
  const kept = (x, room) => {
    const hungry = above(x).find((t) => t.short !== null);
    const [first] = above(x);
    return hungry ? misses(hungry) : room < Math.min(cores, x.wants) / 2 ? `"${first.name}" (${first.priority}) uses the processor` : null;
  };

  // The background of macOS: least important first, the next one when the effect of the last one can be seen, for somebody who has
  // missed the processor for that long, since there every look is only a sample. It comes back in the reverse order.
  const starved = (x) => above(x).find((t) => t.short !== null && !within(t.short, times.settle));
  const mayGo = (x) => background && x.kind === 'run' && x.back === null && x.gets >= 0.1 && up.includes(x);
  const backNext = all.some((t) => within(t.back, times.settle)) ? undefined : backwards.find((x) => mayGo(x) && starved(x));
  /** Why a running task is in the background from now on, and since when nothing keeps it there; why is null: it is not. */
  const behind = (x) => {
    if (x.back === 0) return ['in the background, as before it began'];
    const [first] = above(x);
    // who stands below one that is there belongs there too: otherwise the less important one would get more
    const over = above(x).find((t) => t.back > 0);
    if (x.back === null) {
      const why = !mayGo(x) ? null : over ? `"${over.name}" (${over.priority}) is there` : x === backNext ? misses(starved(x)) : null;
      return [why && `goes into the background: ${why}`];
    }
    if (!first) return [null];
    // what it takes itself is room for it: in the background it may have to do with the small cores while the large ones are idle
    const why = over ? `"${over.name}" (${over.priority}) comes back first` : kept(x, idle + x.gets);
    if (why) return [`in the background: ${why}`];
    const calm = x.calm ?? now;
    return within(calm, times.calm) ? ['in the background: there is room, it comes back in a moment', calm] : [null];
  };

  const row = (x) => {
    const keeps = forGood && rank(x) < CRITICAL && (x.kind === 'rule' ? x : all.find((t) => t.kind === 'rule' && rank(t) < rank(x)));
    const { oom, nice: share } = GIVES[PRIORITIES[rank(x)]];
    const nice = keeps ? 0 : share;
    // a held task stays in the background, and when it goes on, the next look sees what is to be done with it
    const get = (does, why, calm = null, about = null, back = x.state === 'held' && x.back !== null) => ({ does, why, calm, about, nice, oom, back });
    if (x.state === 'waiting' || x.state === 'starting') {
      const stands = obstacle(x);
      if (stands) return get('wait', stands[1], null, stands[0]);
      // one look can fall between two jobs; a critical task does not wait for a second one
      return rank(x) === CRITICAL || x.calm !== null ? get('start', 'there is room', x.calm ?? now) : get('wait', 'there is room, one more look', now, 'room');
    }
    if (x.state === 'held') {
      // its time is up, or that of one that is no more important: that one must not run while this one stands. Not one whose `run` was
      // stopped: it is held until that goes on, and would let all others go at every look
      if (held.some((t) => (t === x || live.includes(t)) && rank(t) <= rank(x) && !within(t.held, times.hold))) return get('run', 'it was held for the longest time there is');
      const tight = beside(x) && (pressed || (available !== null && available < 2 * RESERVE));
      if (!above(x).length && !tight) return get('run', 'nothing more important runs');
      const why = tight ? little : kept(x, idle);
      if (why) return get('hold', why);
      const calm = x.calm ?? now;
      return !within(calm, times.calm) && freeNext === x ? get('run', 'there is room again') : get('hold', 'there is room, it goes on in a moment', calm);
    }
    const why = takes(x);
    if (why && holdNext === x && !within(x.freed, times.slice)) return get('hold', why, null, null, x.back !== null);
    const [there, calm = null] = behind(x);
    if (there) return get('run', there, calm, null, true);
    if (x.back !== null) return get('run', 'comes out of the background');
    if (keeps) return get('run', keeps === x ? 'keeps the share it has: this account could not give it back' : `keeps its full share, as "${keeps.name}" (${keeps.priority}) below it does`);
    return get('run', x.as ? `a ${x.as} task waits for a lock that it has` : nice && !background ? 'gives way to what is more important' : 'keeps its full share');
  };
  return new Map(all.map((t) => [t.id, row(t)]));
}

// ---------------------------------------------------------------------------------------------------------------------
// What the system says and does
// ---------------------------------------------------------------------------------------------------------------------

let spent = 0;
/** The seconds of processor time that the tools started by `timedTool` took so far. */
export const timedSeconds = () => spent;
/** As the tool of machine-load.mjs, but the shell that starts it says what processor time it took. */
export function timedTool(cmd, args) {
  const r = spawnSync('/bin/sh', ['-c', '"$@"; code=$?; times >&2; exit $code', 'sh', cmd, ...args], toolOptions(cmd));
  // the last two lines: the shell itself and what it started, in the form that POSIX gives `times`
  const told = (r.stderr ?? '').trim().split('\n').slice(-2).join(' ');
  for (const [, minutes, seconds] of told.matchAll(/(\d+)m([\d.]+)s/g)) spent += minutes * 60 + Number(seconds);
  return r.status === 0 ? r.stdout : null;
}

/**
 * The layer that touches the system; tests replace it. `spent`: what the tools of the system took so far, where every look needs
 * some. `usable`: the cores that this process, and so a command that it starts, may use; the machine can have more (`taskset`, a container).
 */
export const SYSTEM = {
  ...LOAD_SYSTEM,
  ...(process.platform === 'darwin' ? { tool: timedTool, spent: timedSeconds } : {}),
  pid: process.pid,
  uid: process.getuid?.() ?? -1,
  list: (dir) => fs.readdirSync(dir),
  write: (p, text) => fs.writeFileSync(p, text),
  kill: (pid, signal) => process.kill(pid, signal),
  getNice: (pid) => os.getPriority(pid),
  setNice: (pid, nice) => os.setPriority(pid, nice),
  spawn,
  exists: fs.existsSync,
  usable: () => os.availableParallelism(),
  ask: (script) => new Promise((done) => execFile(POWERSHELL, powershell(script), toolOptions(POWERSHELL), (e, out) => done(e ? null : out))),
};

/** One process from /proc/<pid>/stat. `start` is in clock ticks since the system started: with the pid it names one process. */
export function parseStat(text) {
  const f = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const [ppid, pgid, sid, start] = [1, 2, 3, 19].map((i) => Number(f[i]));
  return { pid: Number.parseInt(text, 10), ppid, pgid, sid, start, state: f[0], cpu: parseStatSeconds(text) ?? 0 };
}

/**
 * Lines of `ps -Ao pid=,ppid=,pgid=,uid=,rss=,pri=,state=,time=,lstart=` on macOS (LC_ALL=C, TZ=UTC). Its `sess` is no session
 * number, so the process group takes the place of the session there. `pri` is the highest priority that a thread of it has now.
 */
export function parsePsTasks(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+([\d:.]+)\s+(\S.*?)\s*$/.exec(line);
    const start = m ? Date.parse(`${m[9]} UTC`) / 1000 : NaN;
    if (!Number.isFinite(start)) return [];
    const [pid, ppid, pgid, uid, rss, pri] = m.slice(1, 7).map(Number);
    return [{ pid, ppid, pgid, sid: pgid, start, state: m[7][0], cpu: m[8].split(':').reduce((sum, part) => sum * 60 + Number(part), 0), uid, memory: rss * 1024, pri }];
  });
}

/** Every process of the machine; on Windows none, since that list takes a second there (`watchTree`). */
export function processes(system) {
  if (system.platform === 'win32') return [];
  if (system.platform !== 'linux') return parsePsTasks(system.tool('/bin/ps', ['-Ao', 'pid=,ppid=,pgid=,uid=,rss=,pri=,state=,time=,lstart=']) ?? '');
  return (quiet(() => system.list('/proc')) ?? []).filter((d) => /^\d+$/.test(d)).flatMap((d) => quiet(() => parseStat(system.file(`/proc/${d}/stat`))) ?? []);
}

/** The sessions that are never touched: this program's own, those of its caller and of everything above it, and the system's. */
export function untouchable(list, pid) {
  const by = new Map(list.map((p) => [p.pid, p]));
  const never = new Set([0, 1]);
  for (let p = by.get(pid); p; p = p.ppid === p.pid ? undefined : by.get(p.ppid)) never.add(p.sid);
  return never;
}

/**
 * The processes of a task: those of its sessions, and what they started, also in a session of its own (a browser). `sessions`
 * (number → start time of its first process, null when that one is gone) learns the new ones, and forgets one that is empty
 * or whose number belongs to another process by now.
 */
export function familyOf(list, sessions, never) {
  const by = new Map(list.map((p) => [p.pid, p]));
  const used = new Set(list.map((p) => p.sid));
  for (const [sid, start] of sessions) if (!used.has(sid) || (by.has(sid) && by.get(sid).start !== start)) sessions.delete(sid);
  const children = Map.groupBy(list, (p) => p.ppid);
  const family = new Set(list.filter((p) => sessions.has(p.sid) && !never.has(p.sid)));
  // a Set also visits what is added on the way
  for (const p of family) for (const child of children.get(p.pid) ?? []) if (!never.has(child.sid)) family.add(child);
  for (const p of family) if (!sessions.has(p.sid)) sessions.set(p.sid, by.get(p.sid)?.start ?? null);
  return [...family];
}

const statusOf = (system, pid) => quiet(() => system.file(`/proc/${pid}/status`)) ?? '';
/** SIGCHLD, which tells a program that one it started has stopped, goes on or has ended. Windows, where nobody asks, has no number for it. */
const CHILD = 1 << ((os.constants.signals.SIGCHLD ?? 17) - 1);
/** Whether it is in this mask of a file in /proc: 16 digits, of which the last 8 have it. */
const hasChild = (text, key) => (Number.parseInt(new RegExp(`^${key}:\\s+\\w{8}(\\w{8})$`, 'm').exec(text)?.[1] ?? '0', 16) & CHILD) !== 0;

/**
 * Whether a program reads from a descriptor (signalfd) what becomes of those it started, as `script` does. It hears that one of them was
 * stopped, however late, and stops itself then, when nobody knows of the hold any more. `text`: its status.
 */
function readsOf(system, pid, text = statusOf(system, pid)) {
  // few block the signal, and the rest is dear
  if (!hasChild(text, 'SigBlk')) return false;
  const dir = `/proc/${pid}/fdinfo`;
  return (quiet(() => system.list(dir)) ?? []).some((fd) => hasChild(quiet(() => system.file(`${dir}/${fd}`)) ?? '', 'sigmask'));
}

/**
 * Adds the memory of each process and whether it runs under this account (`mine`; null: it has ended meanwhile), on Linux also whether
 * it would hear of a hold (`reads`, `readsOf`).
 */
function details(system, family) {
  return family.map((p) => {
    if (p.uid !== undefined) return { ...p, mine: p.uid === system.uid };
    const text = statusOf(system, p.pid);
    const uids = /^Uid:\s+(.+)$/m.exec(text)?.[1].split(/\s+/);
    // without the pages of files, which many processes share and which the system drops when it needs them
    const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text)?.[1] ?? 0);
    if (!uids) return { ...p, mine: null, memory: 0 };
    return { ...p, mine: uids.every((u) => Number(u) === system.uid), memory: (kb('RssAnon') + kb('RssShmem')) * 1024, reads: readsOf(system, p.pid, text) };
  });
}

/** The threads of these processes that run or could run at this moment (macOS). */
function runnable(system, procs) {
  const ready = procs.filter((p) => p.state === 'R').map((p) => p.pid);
  // -M: a line for each thread, with the fields that stand before it first
  const lines = ready.length ? system.tool('/bin/ps', ['-o', 'pid=,state=', '-M', '-p', ready.join(',')]) : '';
  return lines === null ? ready.length : (lines.match(/^\s*\d+\s+R/gm) ?? []).length;
}

/**
 * The cores that these processes got and waited for since the last look (`seen`, what the last call returned; null: there was
 * none). On Linux every thread says both (/proc/<pid>/task/<tid>/schedstat, in nanoseconds). Elsewhere nobody tells the
 * waiting. A Linux without these figures: it is what the load has above the cores, and at most what the processes that are ready
 * to run did not get. macOS: the threads that can run at this moment, less what they got, while the processor is busy; a single
 * look can be off either way, and `feel` takes the average.
 */
export function measure(system, procs, seen, elapsed, reading) {
  const next = new Map();
  let [ran, waited] = [0, 0];
  // a kernel can be built without these figures, and then has no such file or only zeros in it
  const known = /^[1-9]/.test(quiet(() => system.file('/proc/self/schedstat')) ?? '');
  const add = (key, now) => {
    next.set(key, now);
    // one that is new since the last look counts from its beginning, unless it is older than that look
    const was = seen?.get(key) ?? (seen && now[0] + now[1] <= elapsed ? [0, 0] : now);
    ran += Math.max(0, now[0] - was[0]);
    waited += Math.max(0, now[1] - was[1]);
  };
  for (const p of procs) {
    const threads = known ? quiet(() => system.list(`/proc/${p.pid}/task`)) : [p.pid];
    for (const tid of threads ?? []) {
      const text = known ? quiet(() => system.file(`/proc/${p.pid}/task/${tid}/schedstat`)) : null;
      if (text)
        add(
          tid,
          text.split(' ', 2).map((ns) => Number(ns) / 1e9),
        );
      else if (!known) add(tid, [p.cpu, 0]);
    }
  }
  [ran, waited] = [ran / elapsed, waited / elapsed];
  if (system.platform === 'darwin') waited = reading.cpu >= LIMITS.cpu.busy ? runnable(system, procs) - ran : 0;
  else if (!known) waited = Math.min(Math.max(0, (reading.load?.[0] ?? 0) - reading.cores), Math.max(0, procs.filter((p) => p.state === 'R').length - ran));
  return { ran, waited, seen: next };
}

/**
 * Whether Linux shares the processor between sessions before it looks at nice values (autogroup): nice then has no effect
 * between two sessions, and the value of the session has. Not where a control group has a processor share of its own.
 */
export function byAutogroup({ platform, file }) {
  if (platform !== 'linux' || quiet(() => file('/proc/sys/kernel/sched_autogroup_enabled').trim()) !== '1') return false;
  for (const line of (quiet(() => file('/proc/self/cgroup')) ?? '').split('\n')) {
    const [, kinds, group] = /^\d+:([^:]*):(\/.*)$/.exec(line) ?? [];
    if (kinds?.split(',').includes('cpu') && group !== '/') return false;
    if (kinds !== '') continue;
    for (let g = group; ; g = path.posix.dirname(g)) {
      if (quiet(() => file(path.posix.join('/sys/fs/cgroup', g, 'cpu.weight'))) !== null) return false;
      if (g === '/') break;
    }
  }
  return true;
}

/**
 * Whether a share that is taken here stays taken: only nice values count, and this account may not lower one. That is tried with
 * this program itself: refused, nothing has changed; allowed, it goes back up, which everybody may. The rights that it has would
 * not tell: in a container root can have them and is refused all the same.
 */
function takesForGood(system) {
  if (system.platform !== 'linux' || byAutogroup(system)) return false;
  return !quiet(() => {
    const now = system.getNice(system.pid);
    system.setNice(system.pid, Math.max(-20, now - 1));
    system.setNice(system.pid, now);
    return true;
  });
}

const REFUSED = 'a larger share again needs administrator rights';
const LATER = 'Linux changes one session at a time, the others follow';
/**
 * Gives these processes their share on Linux: the value of each session (autogroup), or the nice value of every thread, and the
 * order in which the system would end them when memory runs out. It raises what is below; it lowers only a value that was given here
 * before (`given`, all of them: a program that begins at the moment of a change still takes the old one over), since a command may
 * have made a part of itself less important. `nice` null: only the order of memory; `oom` null: only the share. Returns a note when the system does not let a
 * value come back down, or not yet.
 */
export function give(system, procs, { nice, oom }, given, autogroup) {
  const before = (what) => (now) => given.some((g) => g[what] === now);
  const always = () => true;
  /** null: it has its value, or keeps what it has. Otherwise it could not be changed, with a note where that matters. */
  const change = (now, want, ours, set) => {
    if (!Number.isFinite(now)) return '';
    // below 0 somebody with more rights gave it more than its share: a critical task keeps that
    if (!(now < want || (now > want && ours(now))) || (now < 0 && want === 0)) return null;
    try {
      set(want);
      return null;
    } catch (e) {
      // Node names the error of setPriority in `info`. ESRCH, ENOENT: it has ended
      const code = e.info?.code ?? e.code;
      // EAGAIN: one session in a tenth of a second for an account without rights, the next look tries again
      return code === 'EAGAIN' ? LATER : now > want && ['EPERM', 'EACCES'].includes(code) ? REFUSED : '';
    }
  };
  /** The order of memory: no lower than what somebody with rights gave the program before (systemd does), which the system does not tell. */
  const setOom = (at, now, want) => {
    const write = (n) => quiet(() => (system.write(at, String(n)), true));
    if (write(want) || want > now) return;
    for (let [low, high] = [want, now]; high - low > 1;) {
      const middle = (low + high) >> 1;
      if (write(middle)) high = middle;
      else low = middle;
    }
  };
  // by session or by thread
  const notes = new Map();
  for (const p of procs) {
    if (!p.mine) continue;
    if (nice !== null && autogroup) {
      // a process that has ended, or is closed to others (ssh-agent), does not let its session be changed; another one of it does
      if (![null, LATER].includes(notes.get(p.sid))) {
        const at = `/proc/${p.pid}/autogroup`;
        const now = Number(/ nice (-?\d+)/.exec(quiet(() => system.file(at)) ?? '')?.[1] ?? NaN);
        // from 0 up every account may change it both ways
        notes.set(
          p.sid,
          change(now, nice, always, (n) => system.write(at, String(n))),
        );
      }
    } else if (nice !== null) {
      for (const id of (quiet(() => system.list(`/proc/${p.pid}/task`)) ?? []).map(Number)) {
        const now = quiet(() => system.getNice(id));
        notes.set(
          id,
          change(now, nice, before('nice'), (n) => system.setNice(id, n)),
        );
      }
    }
    if (oom === null) continue;
    const at = `/proc/${p.pid}/oom_score_adj`;
    const now = quiet(() => Number(system.file(at)));
    change(now, oom, before('oom'), (n) => setOom(at, now, n));
  }
  // what can still change comes first: whoever gives a share back goes on until nothing of it is left
  return [LATER, REFUSED].find((note) => [...notes.values()].includes(note)) ?? null;
}
/** Adds a share to those that were given, each of them once. */
const remember = (given, { nice, oom }) => given.some((g) => g.nice === nice && g.oom === oom) || given.push({ nice, oom });

/**
 * What a new command has from a rule of `manage`, when it was started by a program of that rule: it takes the place in the order of
 * memory over, and the nice value. It is told by the value alone, because a session that has just begun is in nobody's list yet.
 */
function tookOver(system, tasks, pid) {
  const now = quiet(() => Number(system.file(`/proc/${pid}/oom_score_adj`)));
  return tasks.flatMap((t) => (t.kind === 'rule' && GIVES[t.as ?? t.priority].oom === now ? [GIVES[t.as ?? t.priority]] : []));
}

/** /proc/locks: who has a lock, and who waits for it. */
export function parseLocks(text) {
  const locks = new Map();
  for (const line of text.split('\n')) {
    const m = /^(\d+):\s*(->)?\s*\S+\s+\S+\s+\S+\s+(\d+) /.exec(line);
    if (!m) continue;
    const lock = locks.get(m[1]) ?? { pid: null, waiters: [] };
    if (m[2]) lock.waiters.push(Number(m[3]));
    else lock.pid = Number(m[3]);
    locks.set(m[1], lock);
  }
  return [...locks.values()].filter((l) => l.pid !== null && l.waiters.length);
}

/**
 * The priority of the most important other task that waits for a lock of these processes, when it is above their own: until
 * they let go of the lock, their work is its work (Linux; elsewhere nobody tells). null: none.
 */
function lentBy(system, list, procs, me, tasks) {
  const text = system.platform === 'linux' ? quiet(() => system.file('/proc/locks')) : null;
  if (!text?.includes('->')) return null;
  const [inside, session] = [new Set(procs.map((p) => p.pid)), new Map(list.map((p) => [p.pid, p.sid]))];
  const waiting = new Set(parseLocks(text).flatMap((l) => (inside.has(l.pid) ? l.waiters.map((pid) => session.get(pid)) : [])));
  const best = Math.max(-1, ...tasks.filter((t) => t.id !== me.id && t.sessions.some(([sid]) => waiting.has(sid))).map((t) => PRIORITIES.indexOf(t.priority)));
  return best > PRIORITIES.indexOf(me.priority) ? PRIORITIES[best] : null;
}

/** Groups with their start times: those whose number does not belong to another process by now. */
const same = (list, groups) =>
  groups.filter(([id, start]) => {
    const first = list.find((p) => p.pid === id);
    return !first || first.start === start;
  });

/**
 * The process groups of a task that may be held, from the top down: every process of the group belongs to the task and to this
 * account, and none would hear of a hold (`readsOf`). What the command itself has stopped has to stay so: such a group is not named,
 * and one in which only some processes stand still is left alone. So is all that is below a group that goes on: who started it would see it stand still.
 */
export function groupsOf(list, procs) {
  const mine = new Map(procs.map((p) => [p.pid, p.mine !== false && !p.reads]));
  const starts = new Map(list.map((p) => [p.pid, p.start]));
  const group = new Map(procs.map((p) => [p.pid, p.pgid]));
  const members = Map.groupBy(list, (p) => p.pgid);
  const all = (id, ok) => members.get(id).every(ok);
  const asleep = (id) => all(id, (p) => 'TZ'.includes(p.state));
  const open = [...new Set(group.values())].filter((id) => id > 1 && all(id, (p) => mine.get(p.pid)) && (asleep(id) || all(id, (p) => p.state !== 'T')));
  // one after the other, as soon as the groups that started its processes are among them; what is above the task does not count
  const found = new Set();
  const below = (id) => (p) => [undefined, id].includes(group.get(p.ppid)) || found.has(group.get(p.ppid));
  const next = () => open.find((id) => !found.has(id) && all(id, below(id)));
  for (let id = next(); id; id = next()) found.add(id);
  return [...found].filter((id) => !asleep(id)).map((id) => [id, starts.get(id) ?? null]);
}

/**
 * Stops these groups from the top down: nobody is asked before the one that started it stands still. A shell with job control, and
 * everybody who waits for a child in the same way, would otherwise hear that it was stopped, and go on without it. A program needs
 * the processor to stop, and one of a small share waits long for it on a full machine: `hurry` gets those that were asked and still
 * move. `asked` has everybody who was asked, and `known` tells it to whoever would have to let them go before they are.
 * Resolves with whether all of them stand still: not in time (`ms`), not when one of them hears of a hold (`readsOf`) that has
 * only begun, and not any more when `held` says that somebody has let them go.
 */
async function standStill(system, groups, ms, { asked, known, held, hurry }) {
  let [nap, once] = [5, false];
  for (const end = performance.now() + ms; held() && performance.now() <= end; await rest(nap)) {
    const list = processes(system);
    if (!list.length) return false;
    const ids = same(list, groups).map(([id]) => id);
    // a shell gives a program that it has just started a group of its own: one that got there while it was asked goes on, for the next look
    for (const p of list) if (!ids.includes(p.pgid) && asked.delete(keyOf(p))) quiet(() => system.kill(p.pid, 'SIGCONT'));
    // one that waits inside the kernel (D, on macOS U) stops before it does anything else
    const moving = list.filter((p) => ids.includes(p.pgid) && !'TtZX'.includes(p.state) && !('DU'.includes(p.state) && asked.has(keyOf(p))));
    const up = new Set(moving.map((p) => p.pid));
    const late = moving.filter((p) => asked.has(keyOf(p)));
    if (late.length) hurry(late);
    // the list costs a millisecond or more
    nap = Math.min(2 * nap, 100);
    const next = moving.filter((p) => !up.has(p.ppid) && !asked.has(keyOf(p)));
    if (next.length) {
      nap = 5;
      for (const p of next) asked.set(keyOf(p), [p.pid, p.start]);
      await known();
      if (!held()) return false;
    }
    for (const p of next) {
      if (readsOf(system, p.pid)) return false;
      quiet(() => system.kill(p.pid, 'SIGSTOP'));
    }
    // one that began while the list was read is not in it, but in the next one: by then nobody is left who could start another
    if (!moving.length && once) return true;
    once = !moving.length;
  }
  return false;
}

/** The numbers under which kill() knows these groups and single processes (`alone`), from the bottom up: who started a program goes on after it. */
const numbers = (groups, alone) => [...groups.map(([id]) => -id), ...alone.map(([pid]) => pid)].toReversed();
/** Lets held groups go on, and processes that were asked to stop: also one that has left its group in that moment. */
function goOn(system, list, groups, asked = []) {
  for (const n of numbers(same(list, groups), same(list, asked))) quiet(() => system.kill(n, 'SIGCONT'));
}

/**
 * Lets held groups go on when the program that holds them is gone, whatever ended that one, SIGKILL included: the pipe between them
 * closes then. Every line it gets replaces the numbers; an empty one takes them away.
 */
const GUARD = 'g=; while read -r l; do g=$l; done; for p in $g; do kill -CONT "$p"; done';

// ---------------------------------------------------------------------------------------------------------------------
// macOS: the background in place of shares. A nice value that was raised comes down again only for root, but every account may
// put its own programs into the background and take them out of it. There they get what the others leave, also of the disk and
// the network, and on Apple silicon the small cores. What they start is there as well
// ---------------------------------------------------------------------------------------------------------------------

const TASKPOLICY = '/usr/sbin/taskpolicy';
/**
 * The highest priority that a program in the background can have. No tool tells who is there: whoever is above this is not, and
 * whoever is not above it can also be a program of one busy thread, which sinks that far while many others want the processor.
 */
const BEHIND = 4;
const keyOf = (p) => String([p.pid, p.start]);

/**
 * Takes the programs of a task out of the background, but for those that were there before. Whether none is left there: one that
 * starts another at this moment hands it on, so it looks again until there is no new one.
 */
function outOfBackground(system, task) {
  const [stay, done] = [new Set(task.before.map(String)), new Set()];
  for (let round = 0; round < 5; round++) {
    const list = processes(system);
    if (!list.some((p) => p.pid === system.pid)) return false;
    // here nobody is left out: a command that looks may belong to the task itself, and to get the full share back harms nobody
    const family = details(system, familyOf(list, new Map(task.sessions), new Set([0, 1]))).sort((a, b) => a.start - b.start);
    const by = new Map(family.map((p) => [p.pid, keyOf(p)]));
    for (const p of family) if (stay.has(by.get(p.ppid)) && p.pri <= BEHIND) stay.add(keyOf(p));
    const left = family.filter((p) => p.mine && p.state !== 'Z' && !stay.has(keyOf(p)) && !done.has(keyOf(p)) && (!round || p.pri <= BEHIND));
    if (!left.length) return true;
    for (const p of left) if (system.tool(TASKPOLICY, ['-B', '-p', String(p.pid)]) !== null) done.add(keyOf(p));
  }
  return false;
}

/**
 * Looks after the background of one task: `step` puts it there or takes it out as the plan says (`back`), and returns the task as
 * it is then; `out` only takes it out. A program that was there before stays there: at the beginning that is one that was never
 * seen outside of it, later also what such a one starts.
 */
function backgroundOf(system, write) {
  let [outside, put] = [new Set(), new Set()];
  const out = (me) => {
    if (!(me.back > 0) || !outOfBackground(system, me)) return me;
    put = new Set();
    return { ...me, back: null, before: [], note: null };
  };
  const into = (me, own, now) => {
    const [before, by] = [new Set(me.before.map(String)), new Map(own.map((p) => [p.pid, keyOf(p)]))];
    for (const p of own) {
      if (p.pri > BEHIND) before.delete(keyOf(p));
      else if (me.back === null ? !outside.has(keyOf(p)) : before.has(by.get(p.ppid))) before.add(keyOf(p));
    }
    // the system can lift one for a moment, but not all of them
    const tried = own.filter((p) => put.has(keyOf(p)));
    const note = tried.length && tried.every((p) => p.pri > BEHIND) ? 'macOS did not put it into the background' : null;
    me = { ...me, back: me.back ?? now, before: own.filter((p) => before.has(keyOf(p))).map((p) => [p.pid, p.start]), note };
    // first everybody who would have to take it out knows of it
    write(me);
    for (const p of own) {
      // once each: what somebody else changes afterwards is left alone
      if (before.has(keyOf(p)) || put.has(keyOf(p)) || !outside.has(keyOf(p))) continue;
      system.tool(TASKPOLICY, ['-b', '-p', String(p.pid)]);
      put.add(keyOf(p));
    }
    return me;
  };
  const step = (me, procs, back, now) => {
    const own = procs.filter((p) => p.mine && p.state !== 'Z').sort((a, b) => a.start - b.start);
    outside = new Set(own.filter((p) => p.pri > BEHIND || outside.has(keyOf(p))).map(keyOf));
    // 0: all of it was there before
    return me.back === 0 ? me : back ? into(me, own, now) : out(me);
  };
  return { step, out };
}

// ---------------------------------------------------------------------------------------------------------------------
// Windows: classes in place of shares, the tree of the processes in place of sessions, and nothing is ever held
// ---------------------------------------------------------------------------------------------------------------------

/** The priority classes by the number that Node has for each: its base priority in the list of the processes, and its name in .NET. */
const CLASSES = { 0: { base: 8, name: 'Normal' }, 10: { base: 6, name: 'BelowNormal' }, 19: { base: 4, name: 'Idle' } };
/**
 * The class that stands for a nice value. A thread of a higher class always goes first there, and all that nobody manages is
 * normal: so nothing is put above that. Below it are two classes: high and normal tasks share one, and differ in whose turn it
 * is and in their workers.
 */
const classOf = (nice) => (nice === 0 ? 0 : nice < GIVES.low.nice ? 10 : 19);

/**
 * Gives processes a class. Each is opened first, so that nobody else can get its number from then on, and is left alone when
 * it did not begin when it should have: then somebody else has the number already.
 */
export const classScript = (procs, nice) =>
  [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$starts = @{ ${procs.map((p) => `${p.pid} = ${p.start}`).join('; ')} }`,
    'foreach ($id in $starts.Keys) {',
    '$p = Get-Process -Id $id',
    '$null = $p.Handle',
    `if ([Math]::Abs($p.StartTime.ToFileTimeUtc() / 10000 - $starts[$id]) -lt 2) { $p.PriorityClass = '${CLASSES[nice].name}' } }`,
  ].join('\n');

/**
 * Looks after a command that has just been started on Windows. The returned function gives its processes a class when that has
 * changed, and says what they take. Only PowerShell lists processes, and takes about a second for it: it is asked in the
 * background, and again only after a hundred times as long, so that it costs a hundredth of a core. Until then the last answer
 * stands.
 */
function watchTree(system, pid, nice, times) {
  // what it starts takes this over; its number is its own as long as nobody has been told that it ended. Only down, as in `give`
  quiet(() => system.getNice(pid) < nice && system.setNice(pid, nice));
  // milliseconds since 1601, as the list has them
  const began = Date.now() + 11_644_473_600_000;
  const [sessions, given] = [new Map(), new Set([CLASSES[nice].base])];
  let [told, before, due, busy] = [{}, { at: began / 1000, processes: [] }, performance.now() + times.list, false];
  const ask = async (want) => {
    const [now] = parseWindows((await system.ask(windowsQuery(0))) ?? '').looks;
    if (!now) return;
    const root = now.processes.find((p) => p.pid === pid);
    // it may have ended while the list was made: who began later only has its number
    if (!sessions.size && root?.start <= began) sessions.set(pid, root.start);
    const procs = familyOf(now.processes, sessions, untouchable(now.processes, system.pid));
    const gets = between([before, { ...now, processes: procs }]).reduce((sum, p) => sum + p.cpu, 0);
    told = { gets, wants: gets, used: procs.reduce((sum, p) => sum + p.memory, 0), sessions: [...sessions] };
    before = now;
    // as `give` does it: up to its share at most, and back only from what it was given here
    const { base } = CLASSES[want];
    const others = procs.filter((p) => p.base > base || (p.base < base && given.has(p.base)));
    given.add(base);
    if (others.length) await system.ask(classScript(others, want));
  };
  return (want) => {
    if (want !== nice) [nice, due] = [want, 0];
    if (busy || performance.now() < due) return told;
    const t0 = performance.now();
    busy = true;
    ask(want)
      .catch(() => {})
      .finally(() => {
        busy = false;
        due = want === nice ? performance.now() + times.rest * (performance.now() - t0) : 0;
      });
    return told;
  };
}

/**
 * What is started for a command on Windows. npm, npx and most tools of a project are batch files there, which only cmd.exe runs.
 * It reads its line as a program: what could mean something to it stands between quotes. Nothing protects a quote, a % or
 * the end of a line on every way through a batch file, so that an argument with one of them is refused.
 */
export function windowsCommand([cmd, ...args], env, exists) {
  const dirs = /[\\/]/.test(cmd) ? [''] : (Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '').replaceAll('"', '').split(';').filter(Boolean);
  const ends = /\.(com|exe|bat|cmd)$/i.test(cmd) ? [''] : ['.com', '.exe', '.bat', '.cmd'];
  const file = dirs.flatMap((dir) => ends.map((end) => (dir ? path.win32.join(dir, cmd + end) : cmd + end))).find(exists);
  if (!/\.(bat|cmd)$/i.test(file ?? cmd)) return { file: cmd, args };
  if (!file) return { error: 'ENOENT' };
  if ([file, ...args].some((a) => /["%\r\n\0]/.test(a))) return { error: 'a batch file cannot get a quote, a % or a line break in an argument' };
  const quote = (a) => (/^[\p{L}\p{N}#$*+\-./:?@\\_]*[\p{L}\p{N}#$*+\-./:?@_]$/u.test(a) ? a : `"${a.replace(/\\+$/, '$&$&')}"`);
  // /s: of the line only the first and the last quote go; /d: no program that starts with every cmd.exe; /v:off: ! means nothing
  return {
    file: path.win32.join(WINDOWS_TOOLS, 'cmd.exe'),
    args: ['/d', '/s', '/v:off', '/c', `"${[`"${file.replaceAll('/', '\\')}"`, ...args.map(quote)].join(' ')}"`],
    options: { windowsVerbatimArguments: true },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The registry: one file per task, written only by the command that looks after it
// ---------------------------------------------------------------------------------------------------------------------

/** What a new task starts with. */
const BLANK = {
  v: 1,
  kind: 'run',
  as: null,
  state: 'waiting',
  started: null,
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
  newest: null,
  sessions: [],
  groups: [],
  note: null,
};
const newTask = (o, system, start, now) => ({ ...BLANK, id: randomBytes(4).toString('hex'), holder: [system.pid, start], since: now, beat: now, ...o });

const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,39}$/u;
const isTime = (x) => x === null || Number.isFinite(x);
// a number of 1 or less would mean "every process" to kill()
const isProcess = (x) => Array.isArray(x) && x.length === 2 && Number.isInteger(x[0]) && x[0] > 1 && isTime(x[1]);
const FIELDS = {
  v: (x) => x === 1,
  id: (x) => typeof x === 'string' && /^[0-9a-f]{8}$/.test(x),
  kind: (x) => x === 'run' || x === 'rule',
  name: (x) => typeof x === 'string' && NAME.test(x),
  priority: (x) => PRIORITIES.includes(x),
  as: (x) => x === null || PRIORITIES.includes(x),
  state: (x) => ['waiting', 'starting', 'running', 'held'].includes(x),
  holder: isProcess,
  pausable: (x) => typeof x === 'boolean',
  note: (x) => x === null || (typeof x === 'string' && x.length < 100),
  ...Object.fromEntries(['since', 'beat', 'used', 'gets', 'misses', 'wants'].map((k) => [k, Number.isFinite])),
  ...Object.fromEntries(['started', 'asked', 'short', 'held', 'freed', 'calm', 'back'].map((k) => [k, isTime])),
  // the file of an older version has none
  newest: (x) => x === undefined || x === null || isProcess(x),
  ...Object.fromEntries(['sessions', 'groups', 'before'].map((k) => [k, (x) => Array.isArray(x) && x.every(isProcess)])),
};
export const isTask = (t) => typeof t === 'object' && t !== null && Object.entries(FIELDS).every(([key, ok]) => ok(t[key]));

/** On Windows a file that another program has open at this moment can be neither read, replaced nor removed; soon after it can. */
export function patiently(act, windows) {
  for (let i = 0; ; i++)
    try {
      return act();
    } catch (e) {
      if (!windows || i === 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      pause(10);
    }
}

/**
 * The folder all power commands of this account share. Another account must not be able to put anything there: the folder is
 * a real one, of this account, and closed to others, or this throws. Every file is replaced in one step. Windows has neither
 * numbers for accounts (`uid` is -1) nor modes: there every account has a temporary folder of its own.
 */
export function openRegistry({ uid, dir = path.join(os.tmpdir(), uid < 0 ? 'fae-power' : `fae-power-${uid}`) }) {
  const windows = uid < 0;
  quiet(() => fs.mkdirSync(dir, { mode: 0o700 }));
  const s = quiet(() => fs.lstatSync(dir));
  if (!s?.isDirectory() || (!windows && (s.uid !== uid || (s.mode & 0o077) !== 0))) throw new Error('its folder in the temporary folder of the system is not one that only this account can use');
  const at = (file) => path.join(dir, file);
  const put = (file, text) => {
    const part = at(`.${randomBytes(4).toString('hex')}`);
    try {
      fs.writeFileSync(part, text, { mode: 0o600, flag: 'wx' });
      patiently(() => fs.renameSync(part, at(file)), windows);
    } catch (e) {
      quiet(() => fs.unlinkSync(part));
      throw e;
    }
  };
  /** The text of a file of this account; a link, a pipe or a file of another account throws. */
  const get = (file) => {
    const fd = patiently(() => fs.openSync(at(file), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK), windows);
    try {
      const f = fs.fstatSync(fd);
      if (!f.isFile() || (!windows && f.uid !== uid)) throw new Error('foreign');
      return fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  };
  return {
    /** Every task, and the names of the files that are none. */
    read() {
      const [tasks, ignored] = [[], []];
      for (const file of fs.readdirSync(dir)) {
        if (file.startsWith('.') || file.endsWith('.set')) continue;
        try {
          const t = JSON.parse(get(file));
          if (!isTask(t) || file !== `${t.id}.json`) throw new Error('no task');
          tasks.push(t);
        } catch (e) {
          // ENOENT: the task ended meanwhile
          if (e.code !== 'ENOENT') ignored.push(file.replace(/[^\w.-]/g, '?').slice(0, 40));
        }
      }
      return { tasks, ignored };
    },
    write: (t) => put(`${t.id}.json`, JSON.stringify(t)),
    remove: (id) => ['json', 'set'].forEach((kind) => quiet(() => patiently(() => fs.unlinkSync(at(`${id}.${kind}`)), windows))),
    /** `power set` never writes into the file of a task, which has one writer: it leaves the wish beside it. */
    wish: (id, priority) => put(`${id}.set`, priority),
    wished(id) {
      const text = quiet(() => get(`${id}.set`));
      return PRIORITIES.includes(text) ? text : null;
    },
  };
}

/**
 * One look at the registry and at the processes. Whoever looks lets go of what nobody looks after any more: a task whose
 * `run` has ended goes on, comes out of the background and leaves the registry, and one that a stopped `run` holds for too long
 * goes on as well.
 */
export function look(system, registry, now, times = TIMES) {
  const { tasks, ignored } = registry.read();
  if (system.platform === 'win32') {
    // there is no process with this number; any other error only says that this account may not touch it (an administrator's prompt)
    const ended = (pid) => {
      try {
        system.kill(pid, 0);
      } catch (e) {
        return e.code === 'ESRCH';
      }
      return false;
    };
    // without a list a number may have been given away: whoever looks after a task also writes every other second. One that
    // could not for a while, on a machine that slept, only writes its file again
    const here = ({ holder: [pid], beat }) => Math.abs(now - beat) < times.stale && !ended(pid);
    for (const t of tasks) if (!here(t)) registry.remove(t.id);
    return { ignored, list: [], tasks: tasks.filter(here) };
  }
  // the processes after the registry: a command that has just written its file is then among them
  const list = processes(system);
  const alive = ([pid, start]) => list.some((p) => p.pid === pid && p.start === start && p.state !== 'Z');
  // without itself in it the list is not to be trusted, and nobody is declared dead
  if (!list.some((p) => p.pid === system.pid)) return { tasks, ignored, list };
  return {
    ignored,
    list,
    tasks: tasks.filter((t) => {
      const here = alive(t.holder);
      if (!here || (t.held !== null && t.groups.length && Math.abs(now - t.held) > times.hold + times.slice)) goOn(system, list, t.groups);
      if (here) return true;
      const back = t.kind === 'rule' ? giveBack(system, registry, t, [GIVES[t.as ?? t.priority]]) !== LATER : !(t.back > 0) || outOfBackground(system, t);
      // its file stays for the next command that looks as long as something of it is left to do
      if (back) registry.remove(t.id);
      return false;
    }),
  };
}

/** Which of two processes began later. Of those of the same hundredth of a second it is the one with the higher number. */
const later = (a, b) => a.start - b.start || a.pid - b.pid;

/**
 * The processes that have a smaller share from a rule of `manage`, as its task (`task`) was at its last look: those of its sessions, but
 * for the sessions in `still`, and what these started since then in a session of its own, which took the values over. An older one
 * was never managed: what it has came from somebody else. And a command has its own `run`.
 */
function indebted(list, task, others, still) {
  const sessions = new Map(task.sessions);
  const own = new Set(sessions.keys());
  const runs = others.flatMap((t) => (t.kind === 'run' ? t.sessions.map(([sid]) => sid) : []));
  // starts are compared with starts: the clock can be set while `manage` runs
  const [pid, start] = task.newest ?? [0, Infinity];
  const since = (p) => later(p, { pid, start }) > 0;
  return familyOf(list, sessions, new Set([0, 1, ...runs.filter((sid) => !own.has(sid))])).filter((p) => !still.has(p.sid) && (own.has(p.sid) || since(p)));
}

/**
 * What `power manage` leaves alone from now on gets the full share back in place of those that were `given`. The command that looks
 * may belong to it: that harms nobody. Returns a note, as `give`, when not all of them did.
 */
function giveBack(system, registry, task, given, still = new Set()) {
  const [own, done] = [new Set(task.sessions.map(([sid]) => sid)), new Set()];
  // nobody may look again after this one: it waits for the turn of every session, and a second for others who change some
  let [turns, rounds] = [own.size + 10, 5];
  while (true) {
    const procs = details(system, indebted(processes(system), task, quiet(() => registry.read().tasks) ?? [], still));
    const autogroup = byAutogroup(system);
    const [here, elsewhere] = [true, false].map((x) => procs.filter((p) => own.has(p.sid) === x));
    const { nice, oom } = GIVES.critical;
    const note = give(system, here, { nice, oom }, given, autogroup);
    // the value of a session is not taken over: a new one has its own
    const more = give(system, elsewhere, { nice: autogroup ? null : nice, oom }, given, autogroup);
    // what one of them started meanwhile still took the old values over: once more, until there is no new one
    const fresh = procs.filter((p) => !done.has(keyOf(p)));
    for (const p of fresh) done.add(keyOf(p));
    if (note === LATER ? !turns-- : !fresh.length || !rounds--) return note ?? more;
    if (note === LATER) pause(100);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// power run
// ---------------------------------------------------------------------------------------------------------------------

/** SIGBREAK is Ctrl+Break on Windows; a name that a system does not have does nothing there. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2', 'SIGBREAK'];
const codeOf = (signal) => 128 + (os.constants.signals[signal] ?? 0);
/** Set for a started command, and with it the sign that a `power run` inside it already belongs to a task. */
const WORKERS_ENV = 'FAE_POWER_WORKERS';

/** Starts a command with the streams of this one. Resolves with its exit code; `started` gets it once it runs. */
function start(system, [cmd, ...args], options, started = () => {}) {
  return new Promise((done) => {
    const cannot = async (why) => {
      await tell(`power: cannot start "${path.basename(cmd)}" (${why})`);
      done(why === 'ENOENT' ? 127 : 126);
    };
    const how = system.platform === 'win32' ? windowsCommand([cmd, ...args], options.env, system.exists) : { file: cmd, args };
    if (how.error) return cannot(how.error);
    const child = system.spawn(how.file, how.args, { stdio: 'inherit', ...options, ...how.options });
    child.on('error', (e) => {
      if (child.pid === undefined) cannot(e.code);
    });
    child.on('exit', (code, signal) => done(code ?? codeOf(signal)));
    if (child.pid !== undefined) started(child);
  });
}

/** Calls `act` for every signal that would end this program, until the returned function is called. */
function onSignals(act) {
  let last = [null, 0];
  const heard = (signal) => {
    // Ctrl+C reaches this program from the terminal and once more from npm: the command gets it once
    if (last[0] === signal && performance.now() - last[1] < 200) return;
    last = [signal, performance.now()];
    act(signal);
  };
  SIGNALS.forEach((s) => process.on(s, heard));
  return () => SIGNALS.forEach((s) => process.off(s, heard));
}

/**
 * Waits for the turn of a command, runs it and looks after it. Resolves with the command's exit code; 3: its turn did not
 * come in time. Once the command runs, this prints nothing: the output is the command's.
 */
export async function run(
  o,
  { system = SYSTEM, times = TIMES, registry = openRegistry(system), read = (r) => readLoad({ ...r, system }), env = process.env, say = (line) => tell(`power: ${line}`, times.patience) } = {},
) {
  // there every signal that a program can hear comes from the console, which the command shares, and a signal sent ends a program
  const [windows, mac] = [system.platform === 'win32', system.platform === 'darwin'];
  // inside another task: that one waited, and its share is this one's
  if (env[WORKERS_ENV]) {
    let child;
    // a session of its own here too: a signal to the group of this program would reach the command, and then once more from here
    const off = onSignals((signal) => !windows && quiet(() => system.kill(-child.pid, signal)));
    return start(system, o.command, { detached: !windows, env }, (c) => {
      child = c;
      // on Linux with autogroup a new session begins with the full share
      quiet(() => system.write(`/proc/${c.pid}/autogroup`, / nice (-?\d+)/.exec(system.file('/proc/self/autogroup'))[1]));
    }).finally(off);
  }

  const asked = o.memory === null ? null : o.memory * GB;
  let now = Date.now();
  const pausable = o.pausable && !windows;
  const note = o.pausable && !pausable ? 'Windows holds no program' : null;
  const self = processes(system).find((p) => p.pid === system.pid);
  // whoever starts this in the background wants the command there too
  let me = newTask({ name: o.name, priority: o.priority, asked, pausable, note, back: mac && self?.pri <= BEHIND ? 0 : null }, system, self?.start ?? null, now);
  const background = backgroundOf(system, registry.write);
  let [child, tree, guard, stopped] = [null, null, null, null];
  let wake;
  const interrupted = new Promise((done) => (wake = done));

  // by process: who was asked to stop, until all of them stand still
  const stopping = new Map();
  const letGo = (list = processes(system)) => {
    if (me.state !== 'held') return;
    goOn(system, list, me.groups, [...stopping.values()]);
    stopping.clear();
    guard?.stdin.write('\n');
    me = { ...me, state: 'running', held: null, freed: Date.now(), calm: null, groups: [] };
  };
  const hold = async (groups, hurry) => {
    if (!guard) {
      guard = system.spawn('/bin/sh', ['-c', GUARD], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: '/', env: {} });
      guard.unref();
      const lost = () => {
        guard = null;
        letGo();
      };
      guard.on('error', lost).on('exit', lost);
      guard.stdin.on('error', () => {});
    }
    me = { ...me, state: 'held', held: me.held ?? Date.now(), gets: 0, misses: 0, short: null, groups };
    // first everybody who would have to let it go knows of it, then it is held. A signal or the end of the guard can let it go meanwhile
    registry.write(me);
    const known = () => new Promise((done) => (guard ? guard.stdin.write(`${numbers(groups, [...stopping.values()]).join(' ')}\n`, done) : done()));
    const stands = await standStill(system, groups, times.still, { asked: stopping, known, held: () => me.state === 'held', hurry });
    if (!stands) return letGo();
    stopping.clear();
    known();
  };

  const off = onSignals((signal) => {
    stopped = signal;
    wake(signal);
    if (!child || windows) return;
    // the whole group, as a terminal does it; a held command cannot act on a signal before it goes on, and is not held again
    quiet(() => system.kill(-child.pid, signal));
    letGo();
  });
  // Ctrl+Z stops this program, not the command, which has a session of its own: it must not stay held meanwhile
  const pause = () => {
    letGo();
    me = background.out(me);
    // nobody writes it until this goes on, and the others would take it for held
    quiet(() => registry.write(me));
    process.kill(process.pid, 'SIGSTOP');
  };
  process.on('SIGTSTP', pause);

  // where every look starts tools of the system, the next one comes later the more they took; but not so late that this seems gone
  let paid = system.spent?.() ?? 0;
  const pace = () => {
    const [was, all] = [paid, system.spent?.() ?? 0];
    paid = all;
    return Math.max(times.tick, Math.min(times.stale / 2, (all - was) * 1000 * times.rest));
  };

  try {
    // ---- its turn
    // not by the clock, which can be set meanwhile
    const end = performance.now() + o.wait * 60_000;
    let [told, workers, reading] = [null, 1, null];
    for (let ms = o.priority === 'critical' ? 50 : Math.min(1000, times.tick); ; ms = pace()) {
      reading = await Promise.race([read({ ms, programs: false }), interrupted]);
      if (stopped) return codeOf(stopped);
      if (asked !== null && asked + RESERVE > reading.memory.total)
        throw new Error(`${o.memory} GB of memory never fit: there are ${gb(reading.memory.total)} in all, and ${gb(RESERVE)} have to stay free`);
      const plan = () => {
        now = Date.now();
        me = { ...me, beat: now, priority: registry.wished(me.id) ?? me.priority };
        const { tasks } = look(system, registry, now, times);
        return [decide({ tasks: [...tasks.filter((t) => t.id !== me.id), me], reading, now, times, background: mac }).get(me.id), tasks];
      };
      let [row, tasks] = plan();
      me = { ...me, calm: row.calm };
      if (row.does === 'start') {
        // a claim that the others see, then everybody once more: of two that start together, the later one sees the claim
        me = { ...me, state: 'starting' };
        registry.write(me);
        [row, tasks] = plan();
        if (row.does === 'start') {
          workers = workersFor({ priority: me.priority, cores: Math.min(reading.cores, system.usable()), free: unspoken(reading.memory.available, tasks, me), asked });
          break;
        }
        me = { ...me, state: 'waiting' };
      }
      registry.write(me);
      if (row.about !== told && row.about !== 'room') {
        told = row.about;
        await say(`"${me.name}" (${me.priority}) waits: ${row.why}`);
        // a signal ends the message, and its time may be over by then
        if (stopped) return codeOf(stopped);
      }
      if (performance.now() >= end) {
        await say(`"${me.name}": no room after ${o.wait} min`);
        return 3;
      }
    }

    // ---- it runs
    const sessions = new Map();
    const given = [];
    const share = (procs, row) => give(system, procs, row, given, byAutogroup(system));
    let [seen, before] = [null, performance.now()];
    const tick = async () => {
      now = Date.now();
      const { tasks, list } = look(system, registry, now, times);
      if (windows) {
        me = { ...me, beat: now, priority: registry.wished(me.id) ?? me.priority };
        me = { ...me, ...tree(classOf(GIVES[me.priority].nice)) };
        return registry.write(me);
      }
      if (!sessions.size) sessions.set(child.pid, list.find((p) => p.pid === child.pid)?.start ?? null);
      const procs = details(system, familyOf(list, sessions, untouchable(list, system.pid)));
      me = { ...me, beat: now, priority: registry.wished(me.id) ?? me.priority, sessions: [...sessions] };
      me.used = procs.reduce((sum, p) => sum + p.memory, 0);
      me.as = lentBy(system, list, procs, me, tasks);
      me.note = null;
      // what is held, and what would be: also a group that began since, or that somebody let go, since a held task is held as a whole
      const can = pausable ? groupsOf(list, procs) : [];
      const held = same(list, me.groups).filter(([id]) => list.some((p) => p.pgid === id));
      const groups = [...held, ...can.filter(([id]) => !held.some(([h]) => h === id))];
      me.pausable = !stopped && groups.length > 0;
      const part = pausable && procs.some((p) => p.mine !== null && !'TZX'.includes(p.state) && !groups.some(([id]) => id === p.pgid));
      const why = procs.some((p) => p.reads) ? 'a program in it, as `script` does, stops itself when it hears of a hold' : 'some of it belongs to another account or stands still already';
      const cannot = pausable && stopped ? 'not held any more after a signal' : part ? `can${groups.length ? ' be held only in part' : 'not be held'}: ${why}` : null;
      // at the first look it has just begun
      if (seen) {
        const m = measure(system, procs, seen, (performance.now() - before) / 1000, reading);
        [seen, before] = [m.seen, performance.now()];
        if (me.state === 'running') me = { ...me, ...feel(me, m, reading.cores, now) };
      } else seen = new Map();
      const row = decide({ tasks: [...tasks.filter((t) => t.id !== me.id), me], reading, now, times, background: mac, forGood: takesForGood(system) }).get(me.id);
      if (mac) me = background.step(me, procs, row.back, now);
      else {
        if (!given.length) given.push(...tookOver(system, tasks, child.pid));
        remember(given, row);
        me.note = share(procs, row);
      }
      me.note ??= cannot;
      me.calm = row.calm;
      if (row.does === 'run') letGo(list);
      else if (me.state === 'running' || can.length) {
        await hold(groups, (late) => mac || share(details(system, late), { nice: 0, oom: null }));
        // that was for the moment
        if (!mac) share(procs, row);
      }
      // a hold can take longer than others wait for a sign of life
      registry.write((me = { ...me, beat: Date.now() }));
    };
    const e = { ...env, [WORKERS_ENV]: String(workers), VITEST_MAX_WORKERS: env.VITEST_MAX_WORKERS || String(workers) };
    let over = false;
    // `detached` is a session of its own, but on Windows a window of its own
    const code = start(system, o.command, { detached: !windows, env: e }, (c) => {
      child = c;
      if (windows) tree = watchTree(system, c.pid, classOf(GIVES[me.priority].nice), times);
      me = { ...me, state: 'running', started: Date.now(), calm: null };
    }).finally(() => (over = true));
    while (!over && child) {
      // nothing that goes wrong here may reach the command, and it is not held by somebody who does not know what happens
      await tick().catch(() => letGo());
      reading = await Promise.race([read({ ms: pace(), programs: false }), code.then(() => null)]);
    }
    return await code;
  } finally {
    off();
    process.off('SIGTSTP', pause);
    letGo();
    guard?.stdin.end();
    // what the command leaves behind keeps its nice value, but not the background
    if (!(me.back > 0) || quiet(() => outOfBackground(system, me))) registry.remove(me.id);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// power manage: programs that something else started
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The rules: a JSON list of { name, priority, folders }. A folder is a full path and means everything that works in it; with
 * a `*` at its end, everything whose folder begins so. The first rule that names a folder counts.
 */
export function parseRules(text) {
  const rules = quiet(() => JSON.parse(text));
  if (!Array.isArray(rules) || !rules.length) throw new Error('the rules are a JSON list of { "name", "priority", "folders" }');
  for (const [i, r] of rules.entries()) {
    const wrong =
      typeof r?.name !== 'string' || !NAME.test(r.name)
        ? 'name'
        : !PRIORITIES.includes(r.priority)
          ? 'priority'
          : !Array.isArray(r.folders) || !r.folders.length || !r.folders.every((f) => typeof f === 'string' && /^\/[^*]*[^*/][^*]*\*?$/.test(f))
            ? 'folders'
            : Object.keys(r).length > 3
              ? 'fields'
              : null;
    if (wrong) throw new Error(`rule ${i + 1}: its ${wrong} ${wrong === 'folders' ? 'are full paths, with a * only at the end' : 'cannot be used'}`);
  }
  return rules.map(({ name, priority, folders }) => ({ name, priority, folders }));
}

const covers = (folder, dir) => (folder.endsWith('*') ? dir.startsWith(folder.slice(0, -1)) : dir === folder || dir.startsWith(`${folder.replace(/\/$/, '')}/`));

/**
 * The processes of each rule: whole sessions in which a program of this account works in one of its folders. A session that two
 * rules find goes to the more important one. A session in `never` belongs to no rule.
 */
export function familiesOf(system, list, rules, never) {
  const [found, rank] = [new Map(), (i) => PRIORITIES.indexOf(rules[i].priority)];
  for (const p of list) {
    if (never.has(p.sid)) continue;
    const dir = quiet(() => system.link(`/proc/${p.pid}/cwd`));
    const i = dir === null ? -1 : rules.findIndex((r) => r.folders.some((f) => covers(f, dir)));
    if (i < 0 || (found.has(p.sid) && rank(found.get(p.sid)) >= rank(i)) || !details(system, [p])[0]?.mine) continue;
    found.set(p.sid, i);
  }
  return rules.map((_, i) => list.filter((p) => found.get(p.sid) === i));
}

/** The rules as tasks (`own`), and one look at their programs (`step`): each is a task like any other, and none is ever held. */
function watch(system, rules, times) {
  const start = processes(system).find((p) => p.pid === system.pid)?.start ?? null;
  const each = rules.map((r) => ({ me: newTask({ kind: 'rule', name: r.name, priority: r.priority, state: 'running', started: 0 }, system, start, Date.now()), seen: null, given: [] }));
  let before = performance.now();
  const step = (registry, reading) => {
    const now = Date.now();
    const { tasks, ignored, list } = look(system, registry, now, times);
    const others = tasks.filter((t) => !each.some((r) => r.me.id === t.id));
    const never = untouchable(list, system.pid);
    // a command under `power run` has somebody who looks after it
    for (const t of others) if (t.kind === 'run') t.sessions.forEach(([sid]) => never.add(sid));
    const elapsed = (performance.now() - before) / 1000;
    before = performance.now();
    const firsts = new Map(list.map((p) => [p.pid, p.start]));
    const last = list.toSorted(later).at(-1);
    const families = familiesOf(
      system,
      list,
      each.map((r, i) => ({ ...rules[i], priority: registry.wished(r.me.id) ?? rules[i].priority })),
      never,
    );
    each.forEach((r, i) => {
      const procs = details(system, families[i]);
      const m = measure(system, procs, r.seen, elapsed, reading);
      r.procs = procs;
      r.seen = m.seen;
      r.me = { ...r.me, ...feel(r.me, m, reading.cores, now), beat: now, priority: registry.wished(r.me.id) ?? r.me.priority, used: procs.reduce((sum, p) => sum + p.memory, 0) };
      r.me.sessions = [...new Set(families[i].map((p) => p.sid))].map((sid) => [sid, firsts.get(sid) ?? null]);
      r.me.newest = last ? [last.pid, last.start] : null;
    });
    const mine = each.map((r) => r.me);
    each.forEach((r) => (r.me.as = lentBy(system, list, r.procs, r.me, [...others, ...mine])));
    const forGood = takesForGood(system);
    return { each, list, ignored, others, forGood, rows: decide({ tasks: [...others, ...mine], reading, now, times, background: system.platform === 'darwin', forGood }) };
  };
  return { own: each, step };
}

const onlyLinux = ({ platform }) => {
  if (platform !== 'linux') throw new Error('rules find programs by the folder they work in, which is read on Linux only');
};

/** Keeps the shares of the programs that the rules name, until `minutes` are over or a signal comes; then it gives them back. */
export async function manage(o, { system = SYSTEM, times = TIMES, registry = openRegistry(system), read = readLoad, say = (line) => tell(`power: ${line}`, times.patience) } = {}) {
  onlyLinux(system);
  const { own, step } = watch(system, parseRules(fs.readFileSync(o.rules, 'utf8')), times);
  const another = () => look(system, registry, Date.now(), times).tasks.some((t) => t.kind === 'rule' && !own.some((r) => r.me.id === t.id));
  let [stopped, wake] = [null, null];
  const signalled = new Promise((done) => (wake = done));
  const off = onSignals((signal) => wake((stopped = signal)));
  // not by the clock, as in `run`
  const end = performance.now() + o.minutes * 60_000;
  let told = false;
  try {
    // As in `run`, a claim that the others see and then one more look. Who finds a claim before its own ends; of those that
    // claimed at the same moment each takes its claim back and tries again after a while of its own. So one goes on, not two or none.
    for (;;) {
      if (another()) throw new Error('another "power manage" runs already');
      for (const r of own) registry.write((r.me = { ...r.me, beat: Date.now() }));
      if (!another()) break;
      for (const r of own) registry.remove(r.me.id);
      await Promise.race([rest(50 + Math.random() * 450), signalled]);
      if (stopped) return codeOf(stopped);
    }
    for (let ms = 1; performance.now() < end; ms = Math.min(times.tick, Math.max(1, end - performance.now()))) {
      const reading = await Promise.race([read({ ms, programs: false }), signalled]);
      if (stopped) return codeOf(stopped);
      try {
        const before = own.map((r) => r.me);
        const state = step(registry, reading);
        // what works elsewhere by now, or was started there, has its full share again before another rule may find it
        own.forEach((r, i) => {
          const still = new Set(r.me.sessions.map(([sid]) => sid));
          if (indebted(state.list, before[i], state.others, still).length) giveBack(system, registry, before[i], r.given, still);
        });
        for (const r of own) {
          const row = state.rows.get(r.me.id);
          remember(r.given, row);
          r.me.note = give(system, r.procs, row, r.given, byAutogroup(system));
          registry.write(r.me);
        }
        if (state.forGood && !told) await say('the programs of the rules keep the share they have: only nice values count here, and this account could not lower one again');
        told ||= state.forGood;
      } catch (e) {
        // a full disk, for example: the shares stay as they are until the next look
        await say(`one look failed (${e.code ?? 'error'})`);
      }
    }
    // a signal can end a message after the last look
    return stopped ? codeOf(stopped) : 0;
  } finally {
    off();
    // first everybody has it back, then this says who has not, all at once: a message can wait, and a signal ends one of them
    const kept = [];
    for (const r of own) {
      const note = giveBack(system, registry, r.me, r.given);
      if (note !== LATER) registry.remove(r.me.id);
      if (note) kept.push(`"${r.me.name}" (${r.me.priority}) keeps a smaller share: ${note}`);
    }
    if (kept.length) await say(kept.join('\npower: '));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// power status, power set, the command line
// ---------------------------------------------------------------------------------------------------------------------

/** The tasks and what is done with each of them. With `rules`: also what `manage` would do with them, without doing it. */
export async function status(o, { system = SYSTEM, times = TIMES, registry = openRegistry(system), read = readLoad } = {}) {
  if (o.rules !== null) onlyLinux(system);
  const windows = system.platform === 'win32';
  const { step } = watch(system, o.rules === null ? [] : parseRules(fs.readFileSync(o.rules, 'utf8')), times);
  if (o.rules !== null) step(registry, await read({ ms: 1, programs: false }));
  const reading = await read({ ms: 1000, programs: false });
  const { each, others, ignored, rows } = step(registry, reading);
  const mac = system.platform === 'darwin';
  const tasks = [...others, ...each.map((r) => ({ ...r.me, preview: true }))];
  return {
    at: reading.at,
    cores: reading.cores,
    cpu: reading.cpu,
    memoryFree: reading.memory.available,
    verdict: reading.verdict,
    ignored,
    // nothing here needs it, and what root starts belongs to root, with every file that it writes
    administrator: mac && system.uid === 0,
    tasks: [...rows].map(([id, row]) => {
      const t = tasks.find((x) => x.id === id);
      const { name, priority, as, state, asked, used, gets, misses, wants, pausable, back, note, sessions } = t;
      // before PowerShell has listed the processes of a task nobody knows what they take
      const measured = windows && state === 'running' && !sessions.length ? { gets: null, wants: null, used: null } : { gets, wants, used };
      // Windows has the classes that Node calls 0, 10 and 19, and does not say what a program waited for
      const share = windows ? { nice: classOf(row.nice), oom: 0 } : mac ? { nice: 0, oom: 0, background: back !== null } : { nice: row.nice, oom: row.oom };
      return {
        id,
        name,
        priority,
        as,
        state,
        does: row.does,
        why: row.why,
        share,
        ...measured,
        misses: windows ? null : misses,
        asked,
        pausable,
        note,
        sessions: sessions.map(([sid]) => sid),
        ...(t.preview ? { preview: true } : {}),
      };
    }),
  };
}

/** The status for a person. */
export function format(s) {
  const lines = s.tasks.map((t) => {
    const cpu =
      t.gets === null
        ? 'cores and memory not measured'
        : t.state === 'running'
          ? `gets ${round(t.gets)} cores${t.misses === null ? '' : `, misses ${round(t.misses)}`}`
          : t.state === 'held'
            ? `wanted ${round(t.wants)} cores`
            : '';
    const memory = t.asked === null ? (t.used ? gb(t.used) : '') : t.used === null ? `asked ${gb(t.asked)}` : `${round(t.used / GB)} of ${gb(t.asked)}`;
    const state = t.preview ? 'found' : t.state;
    return `  ${t.priority.padEnd(8)}  ${t.name.padEnd(16)}  ${t.id}  ${state.padEnd(8)} ${cpu.padEnd(28)} ${memory.padEnd(12)} ${t.why}${t.note ? ` (${t.note})` : ''}`;
  });
  return [
    `${s.cores} cores, ${s.cpu === null ? 'not measured' : `${Math.round(s.cpu * 100)} % in use`}; ${s.memoryFree === null ? 'memory not measured' : `${gb(s.memoryFree)} of memory free`}`,
    ...(lines.length ? lines : ['  no task']),
    ...s.ignored.map((file) => `  ignored: ${file} is not a task of this account`),
    ...(s.administrator ? ['  this runs as root, which it does not need: what root starts, and every file of it, belongs to root'] : []),
  ].join('\n');
}

/** Gives a task another priority; the command that looks after it takes it over at its next look. */
export function set(o, { system = SYSTEM, times = TIMES, registry = openRegistry(system) } = {}) {
  const { tasks } = look(system, registry, Date.now(), times);
  const found = tasks.filter((t) => t.id === o.task || t.name === o.task);
  if (found.length !== 1) throw new Error(found.length ? `${found.length} tasks have this name, use the id: ${found.map((t) => t.id).join(', ')}` : `no task "${o.task}"`);
  registry.wish(found[0].id, o.priority);
  return `"${found[0].name}": ${found[0].priority} -> ${o.priority}`;
}

export const USAGE = `Use: npm run -s power -- run --priority ${[...PRIORITIES].reverse().join('|')} [--name <name>] [--memory <GB>] [--pausable] [--wait <minutes>] -- <command ...>
     npm run -s power -- status [--rules <file>] [--json]
     npm run -s power -- set <name|id> <priority>
     npm run -s power -- manage --rules <file> [--for <minutes>]`;

/** What the command line asks for; throws on anything it does not know. */
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const cut = rest.indexOf('--');
  const [words, command] = mode === 'run' && cut >= 0 ? [rest.slice(0, cut), rest.slice(cut + 1)] : [rest, []];
  const known = { run: ['priority', 'name', 'memory', 'pausable', 'wait'], status: ['rules', 'json'], set: [], manage: ['rules', 'for'] }[mode];
  if (!known) throw new Error(mode === undefined ? 'say what to do' : `unknown command "${mode}"`);
  const [given, plain] = [{}, []];
  for (let i = 0; i < words.length; i++) {
    if (!words[i].startsWith('--')) plain.push(words[i]);
    else {
      const key = words[i].slice(2);
      if (!known.includes(key) || key in given) throw new Error(`${known.includes(key) ? 'twice' : 'unknown option'} "${words[i]}"`);
      given[key] = key === 'pausable' || key === 'json' ? true : words[++i];
      if (given[key] === undefined) throw new Error(`${words[i - 1]} needs a value`);
    }
  }
  if (plain.length !== (mode === 'set' ? 2 : 0))
    throw new Error(mode === 'set' ? 'set needs a task and a priority' : `"${plain[0]}" is not an option${mode === 'run' ? '; the command comes after --' : ''}`);
  const number = (key, or) => {
    if (given[key] === undefined) return or;
    const n = Number(given[key]);
    if (!(n > 0 && n <= 86400)) throw new Error(`--${key} must be a number above 0, not "${given[key]}"`);
    return n;
  };
  const priority = (p) => {
    if (!PRIORITIES.includes(p)) throw new Error(`the priority is one of ${PRIORITIES.join(', ')}`);
    return p;
  };
  if (mode === 'set') return { mode, task: plain[0], priority: priority(plain[1]) };
  if (mode === 'status') return { mode, rules: given.rules ?? null, json: given.json ?? false };
  if (mode === 'manage') {
    if (!given.rules) throw new Error('manage needs --rules <file>');
    return { mode, rules: given.rules, minutes: number('for', Infinity) };
  }
  if (!command.length) throw new Error('run needs a command after --');
  // the name of the program's file, as in machine-load.mjs, never its arguments
  const name =
    given.name ??
    (path
      .basename(command[0])
      .replace(/[^\p{L}\p{N}_ .-]/gu, '')
      .replace(/^[ .-]+/, '')
      .slice(0, 40) ||
      'command');
  if (!NAME.test(name)) throw new Error('--name has up to 40 letters, digits, spaces, dots, - and _');
  return { mode, priority: priority(given.priority), name, memory: number('memory', null), pausable: given.pausable ?? false, wait: number('wait', 30), command };
}

/** The command. Resolves with its exit code; 2: it could not do what was asked for. */
export async function main(argv, deps = {}) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    await tell(`${e.message}.\n${USAGE}`);
    return 2;
  }
  try {
    if (o.mode === 'run') return await run(o, deps);
    if (o.mode === 'manage') return await manage(o, deps);
    if (o.mode === 'set') print(set(o, deps));
    else {
      const s = await status(o, deps);
      print(o.json ? JSON.stringify(s) : format(s));
    }
    return 0;
  } catch (e) {
    // without the path that a message of the file system carries
    await tell(`power: ${e.syscall ? `${e.syscall} failed (${e.code})` : e.message}`);
    return 2;
  }
}
