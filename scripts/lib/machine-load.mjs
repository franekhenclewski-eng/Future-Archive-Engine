/**
 * How loaded this machine is: processor, memory, disk and the programs that use most of it, and one verdict (room, busy,
 * overloaded). Node only, no dependency, so it also runs before `npm ci`. Linux is read from /proc, macOS from vm_stat,
 * sysctl and ps. A value the system does not give is null and printed as "not measured", never as zero.
 *
 * Only program names are read, never command lines or accounts: the output can be pasted anywhere.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

export const GB = 2 ** 30;

/**
 * Where "busy" and "overloaded" begin. Load is the number of programs that run or wait, per core. A render worker needs
 * about 1 GB and Blender 2 to 4 GB, so a heavy job wants about a third of a 16 GB machine free. Disk: above 80 % used the
 * repository's rule is to clean up; below 2 GB a run fails for space.
 */
export const LIMITS = {
  loadPerCore: { busy: 1.5, overloaded: 3 },
  memoryFree: { busy: 0.3, overloaded: 0.1 },
  diskUsed: { busy: 0.8 },
  diskFreeGb: { overloaded: 2 },
};

const LEVELS = ['room', 'busy', 'overloaded'];
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** Share of the processor in use between two readings of os.cpus(), 0 to 1; null when no time has passed. */
export function cpuShare(before, after) {
  const sum = (cpus) => cpus.reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + Object.values(c.times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });
  const [a, b] = [sum(before), sum(after)];
  return b.all > a.all ? Math.min(1, Math.max(0, 1 - (b.idle - a.idle) / (b.all - a.all))) : null;
}

/** /proc/meminfo in bytes: what programs can still get (MemAvailable), and the swap in use. */
export function parseMeminfo(text) {
  const kb = (key) => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  const [total, free] = [kb('SwapTotal'), kb('SwapFree')];
  return { available: kb('MemAvailable'), swapUsed: total === null || free === null ? null : total - free };
}

/** /proc/pressure/memory: 'warn' when programs waited for memory 10 % of the last ten seconds, 'critical' when all did. */
export function parsePressure(text) {
  const avg = (kind) => {
    const m = new RegExp(`^${kind} avg10=([\\d.]+)`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const [some, full] = [avg('some'), avg('full')];
  if (some === null) return null;
  return full !== null && full >= 10 ? 'critical' : some >= 10 ? 'warn' : 'normal';
}

/**
 * `vm_stat` of macOS: the memory programs can still get. os.freemem() there counts only empty pages, and macOS keeps
 * almost none. Used is what Activity Monitor calls "Memory Used": anonymous pages that cannot be purged, wired pages and
 * the compressor. null when a line is missing.
 */
export function parseVmStat(text, total) {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (key) => Number(new RegExp(`^"?${key}"?:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text)?.[1]);
  const used = (pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page;
  return Number.isFinite(used) && used > 0 ? Math.max(0, total - used) : null;
}

/** `sysctl -n vm.swapusage` of macOS: the swap in use, in bytes. */
export function parseSwapUsage(text) {
  const m = /used = ([\d.]+)([KMGT])/.exec(text);
  return m ? Number(m[1]) * 1024 ** ('KMGT'.indexOf(m[2]) + 1) : null;
}

/** `sysctl -n kern.memorystatus_vm_pressure_level` of macOS: 1 normal, 2 warn, 4 critical. */
export const parsePressureLevel = (text) => ({ 1: 'normal', 2: 'warn', 4: 'critical' })[Number(text.trim())] ?? null;

/** Lines of `ps -Ao pid=,pcpu=,rss=,comm=`. macOS gives the whole path of a program: only its name is kept. */
export function parsePs(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+([\d.,]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return m ? [{ pid: Number(m[1]), cpu: Number(m[2].replace(',', '.')) / 100, memory: Number(m[3]) * 1024, name: m[4].split('/').pop() }] : [];
  });
}

/** Processor time of a program from /proc/<pid>/stat, in seconds. Its name may hold spaces and brackets. */
export function parseStatSeconds(text) {
  const f = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(f[11]) + Number(f[12]);
  return Number.isFinite(ticks) ? ticks / 100 : null;
}

/**
 * Programs of the same name together, the busiest first: those that use a twentieth of a core or 1 GB of memory. `cpu` is
 * in cores (1.5 = one and a half).
 */
export function topPrograms(processes, count = 5) {
  const by = new Map();
  for (const p of processes) {
    const g = by.get(p.name) ?? { name: p.name, count: 0, cpu: 0, memory: 0 };
    by.set(p.name, { ...g, count: g.count + 1, cpu: g.cpu + p.cpu, memory: g.memory + p.memory });
  }
  return [...by.values()]
    .filter((g) => g.cpu >= 0.05 || g.memory >= GB)
    .sort((a, b) => b.cpu - a.cpu || b.memory - a.memory)
    .slice(0, count);
}

/**
 * The verdict of a reading: the worst of its values, with a reason for each one that is not in order. Without the load or
 * the memory nobody knows whether there is room, so it never says "room" then.
 */
export function verdict(r) {
  const reasons = [];
  let level = 0;
  const add = (l, why) => {
    level = Math.max(level, l);
    reasons.push(why);
  };
  const { loadPerCore: L, memoryFree: M, diskUsed: U, diskFreeGb: F } = LIMITS;
  if (r.load === null) add(1, 'load not measured');
  else {
    const perCore = r.load[0] / r.cores;
    if (perCore >= L.busy) add(perCore >= L.overloaded ? 2 : 1, `load ${round(r.load[0])} on ${r.cores} cores`);
  }
  if (r.memory.available === null) add(1, 'memory not measured');
  else {
    const free = r.memory.available / r.memory.total;
    if (free < M.busy) add(free < M.overloaded ? 2 : 1, `${round(r.memory.available / GB)} GB of memory free`);
  }
  if (r.memory.pressure === 'warn' || r.memory.pressure === 'critical') add(r.memory.pressure === 'critical' ? 2 : 1, `memory pressure: ${r.memory.pressure}`);
  if (r.disk) {
    const used = r.disk.used / (r.disk.used + r.disk.free);
    if (r.disk.free < F.overloaded * GB) add(2, `${round(r.disk.free / GB)} GB of disk free`);
    else if (used > U.busy) add(1, `disk ${Math.round(used * 100)} % used`);
  }
  return { level: LEVELS[level], reasons };
}

const quiet = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};
/** Output of a system tool, or null when it is missing or fails. LC_ALL=C: numbers with a point in every language. */
const tool = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, env: { ...process.env, LC_ALL: 'C' } });
  return r.status === 0 ? r.stdout : null;
};
const SYSTEM = { platform: process.platform, tool, file: (p) => fs.readFileSync(p, 'utf8') };

function memory({ platform, tool, file }) {
  const total = os.totalmem();
  if (platform === 'linux') {
    const m = quiet(() => parseMeminfo(file('/proc/meminfo')));
    return { total, available: m?.available ?? null, swapUsed: m?.swapUsed ?? null, pressure: quiet(() => parsePressure(file('/proc/pressure/memory'))) };
  }
  if (platform === 'darwin') {
    const via = (args, parse, cmd = 'sysctl') => {
      const out = tool(cmd, args);
      return out === null ? null : parse(out);
    };
    return {
      total,
      available: via([], (t) => parseVmStat(t, total), 'vm_stat'),
      swapUsed: via(['-n', 'vm.swapusage'], parseSwapUsage),
      pressure: via(['-n', 'kern.memorystatus_vm_pressure_level'], parsePressureLevel),
    };
  }
  return { total, available: os.freemem(), swapUsed: null, pressure: null };
}

function disk(dir) {
  const s = quiet(() => fs.statfsSync(dir));
  return s && s.blocks > 0 ? { used: (s.blocks - s.bfree) * s.bsize, free: s.bavail * s.bsize } : null;
}

/** Seconds of processor time of every running program (Linux), by pid. */
const cpuSeconds = ({ file }) => new Map((quiet(() => fs.readdirSync('/proc')) ?? []).filter((d) => /^\d+$/.test(d)).map((d) => [Number(d), quiet(() => parseStatSeconds(file(`/proc/${d}/stat`)))]));

/**
 * One reading over `ms` milliseconds. On Linux the processor share of a program is measured in that time (`ps` gives the
 * average since the program started); macOS gives a recent average itself.
 */
export async function readLoad({ dir = process.cwd(), ms = 1000, system = SYSTEM } = {}) {
  const linux = system.platform === 'linux';
  const [cpus, programs, t0] = [os.cpus(), linux ? cpuSeconds(system) : null, performance.now()];
  await new Promise((done) => setTimeout(done, ms));
  const [cpusAfter, programsAfter, seconds] = [os.cpus(), linux ? cpuSeconds(system) : null, (performance.now() - t0) / 1000];
  const ps = system.platform === 'win32' ? null : system.tool('ps', ['-Ao', 'pid=,pcpu=,rss=,comm=']);
  const spent = (pid) => Math.max(0, (programsAfter?.get(pid) ?? 0) - (programs?.get(pid) ?? programsAfter?.get(pid) ?? 0)) / seconds;
  const r = {
    at: new Date().toISOString(),
    platform: system.platform,
    cores: os.availableParallelism(),
    cpu: cpuShare(cpus, cpusAfter),
    load: system.platform === 'win32' ? null : os.loadavg().map((x) => round(x, 2)),
    memory: memory(system),
    disk: disk(dir),
    programs: ps === null ? null : topPrograms(parsePs(ps).map((p) => (linux ? { ...p, cpu: spent(p.pid) } : p))),
  };
  return { ...r, verdict: verdict(r) };
}

const NOT = 'not measured';
const gb = (bytes) => (bytes === null ? NOT : `${round(bytes / GB)} GB`);
const pct = (share) => (share === null ? NOT : `${Math.round(share * 100)} %`);
const ADVICE = { room: 'a heavy job can start', busy: 'no further heavy job', overloaded: 'let running work finish first' };
const headline = ({ level, reasons }) => `${level.toUpperCase()}: ${ADVICE[level]}${reasons.length ? ` (${reasons.join('; ')})` : ''}`;

/** The reading for a person. */
export function format(r) {
  const swap = r.memory.swapUsed === null ? `swap ${NOT}` : `swap ${gb(r.memory.swapUsed)}`;
  return [
    headline(r.verdict),
    `  processor  ${pct(r.cpu)} of ${r.cores} cores; load ${r.load ? r.load.map((x) => round(x)).join(', ') + ' (1, 5, 15 min)' : NOT}`,
    `  memory     ${gb(r.memory.available)} free of ${gb(r.memory.total)}; ${swap}; pressure ${r.memory.pressure ?? NOT}`,
    `  disk       ${r.disk ? `${gb(r.disk.free)} free, ${pct(r.disk.used / (r.disk.used + r.disk.free))} used` : NOT}`,
    ...(r.programs ?? []).map((p, i) => `  ${i ? '        ' : 'programs'}   ${p.name}${p.count > 1 ? ` x${p.count}` : ''}: ${round(p.cpu)} cores, ${gb(p.memory)}`),
    ...(r.programs ? [] : [`  programs   ${NOT}`]),
  ].join('\n');
}

/** The reading in one line, for --watch. */
export function formatLine(r) {
  const top = r.programs?.[0];
  return [
    r.at.slice(11, 19),
    r.verdict.level.padEnd(10),
    `cpu ${pct(r.cpu)}`,
    `load ${r.load ? round(r.load[0]) : NOT}`,
    `memory ${gb(r.memory.available)} free`,
    `disk ${gb(r.disk?.free ?? null)} free`,
    ...(top ? [`${top.name} ${round(top.cpu)} cores`] : []),
  ].join('  ');
}

/** What the command line asks for; throws on anything it does not know. */
export function parseArgs(argv) {
  const o = { mode: 'once', seconds: 5, minutes: 30, json: false };
  const number = (i, what) => {
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) return null;
    const n = Number(argv[i + 1]);
    if (!(n > 0 && n <= 86400)) throw new Error(`${what} must be a number above 0, not "${argv[i + 1]}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') o.json = true;
    else if (argv[i] === '--watch' || argv[i] === '--wait') {
      if (o.mode !== 'once') throw new Error('use --watch or --wait, not both');
      o.mode = argv[i].slice(2);
      const n = number(i, o.mode === 'watch' ? 'the seconds of --watch' : 'the minutes of --wait');
      if (n !== null) {
        o[o.mode === 'watch' ? 'seconds' : 'minutes'] = n;
        i++;
      }
    } else throw new Error(`unknown option "${argv[i]}"`);
  }
  return o;
}

/**
 * Wait until two readings in a row say "room" (one can be a gap between two jobs), at most `minutes`. Returns whether
 * there is room. `read`, `sleep` and `now` are replaced in tests.
 */
export async function waitForRoom({ minutes, read, sleep, now, onReading = () => {} }) {
  const end = now() + minutes * 60_000;
  for (let inRow = 0; ;) {
    const r = await read();
    onReading(r);
    inRow = r.verdict.level === 'room' ? inRow + 1 : 0;
    if (inRow === 2) return true;
    if (now() >= end) return false;
    await sleep(Math.min(10_000, Math.max(0, end - now())));
  }
}
