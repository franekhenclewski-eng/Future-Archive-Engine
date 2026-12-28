/**
 * How loaded this machine is: processor, memory, disk and the programs that use most of it, and one verdict (room, busy,
 * overloaded). Node only, no dependency, so it also runs before `npm ci`. Linux is read from /proc and the memory limit
 * of the container, macOS from vm_stat, sysctl and ps, Windows from Node and PowerShell. A value the system does not give
 * is null and printed as "not measured", never as zero. Not tested on a Mac: tests imitate the output of its tools.
 *
 * A program goes by the name of its file, never by its command line, its title or its account: the output can be pasted
 * anywhere.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const GB = 2 ** 30;

/**
 * Where "busy" and "overloaded" begin. Load is the number of programs that run or wait, per core; it follows a new job
 * only after a minute or so, the processor in use follows it at once. Memory is an amount, not a share: a render worker
 * needs about 1 GB and Blender 2 to 4 GB on every machine. Disk: above 95 % used the repository's rule is to clean up,
 * unless a large disk still has plenty; below 2 GB a run fails for space. The queue is what Windows has instead of a load:
 * the threads that wait for a core. Those that run are not in it, so its limit is one lower. Two for each core is also where
 * Microsoft's guides see a processor that is too small.
 */
export const LIMITS = {
  cpu: { busy: 0.85 },
  loadPerCore: { busy: 1, overloaded: 3 },
  queuePerCore: { overloaded: 2 },
  memoryFreeGb: { busy: 5, overloaded: 1.5 },
  disk: { usedShare: 0.95, freeGb: 50, overloadedFreeGb: 2 },
};

const LEVELS = ['room', 'busy', 'overloaded'];
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** Share of the processor in use between two readings of os.cpus(), 0 to 1; null when no time has passed. */
export function cpuShare(before, after) {
  const sum = (cpus) => cpus.reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + Object.values(c.times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });
  const [a, b] = [sum(before), sum(after)];
  return b.all > a.all ? Math.min(1, Math.max(0, 1 - (b.idle - a.idle) / (b.all - a.all))) : null;
}

/**
 * The times of the whole processor from /proc/stat, in the shape of os.cpus(). The time in which it only waits for the disk
 * is idle time here; os.cpus() leaves it out, so that a processor with nothing to do but wait would look busy.
 */
export function parseProcStat(text) {
  const m = /^cpu +(\d+(?: \d+){4,})/m.exec(text);
  if (!m) return null;
  const [user, nice, sys, idle, disk, irq = 0, softirq = 0, steal = 0] = m[1].split(' ').map(Number);
  return [{ times: { user, nice, sys, idle: idle + disk, irq: irq + softirq + steal } }];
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

/**
 * What the memory limit of the container this runs in leaves (cgroup v1 and v2), or null without a limit. /proc/meminfo
 * speaks of the whole machine, but a program is killed at the limit of its own group or of one above it. The file cache
 * counts as free, as in MemAvailable: the system drops it when a program needs the memory.
 */
export function containerRoom(file) {
  const read = (p) => quiet(() => file(p));
  const number = (p) => {
    const text = read(p);
    return text !== null && /^\d+\s*$/.test(text) ? Number(text) : null;
  };
  let least = null;
  for (const line of (read('/proc/self/cgroup') ?? '').split('\n')) {
    const m = /^\d+:([^:]*):(\/.*)$/.exec(line);
    const v2 = m?.[1] === '';
    if (!m || !(v2 || m[1].split(',').includes('memory'))) continue;
    const root = v2 ? '/sys/fs/cgroup' : '/sys/fs/cgroup/memory';
    for (let group = m[2]; ; group = path.posix.dirname(group)) {
      const at = (f) => path.posix.join(root, group, f);
      const [total, used] = (v2 ? ['memory.max', 'memory.current'] : ['memory.limit_in_bytes', 'memory.usage_in_bytes']).map((f) => number(at(f)));
      // no limit is "max" in v2 and a number near 2^63 in v1
      if (total !== null && used !== null && total < 2 ** 60) {
        const stat = read(at('memory.stat')) ?? '';
        // both lists of the page cache, as the kernel itself counts them for MemAvailable
        const cache = ['inactive_file', 'active_file'].reduce((sum, k) => sum + Number(new RegExp(`^${v2 ? '' : 'total_'}${k} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0), 0);
        const available = Math.min(total, Math.max(0, total - used + cache));
        if (least === null || available < least.available) least = { total, available };
      }
      if (group === '/') break;
    }
  }
  return least;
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

/**
 * Lines of `ps -Ao pid=,pcpu=,rss=,ucomm=`. ucomm on macOS is the name of the program's file; comm there is its first
 * argument, where some programs write a title with what they work on.
 */
export function parsePs(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+([\d.,]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return m ? [{ pid: Number(m[1]), cpu: Number(m[2].replace(',', '.')) / 100, memory: Number(m[3]) * 1024, name: m[4] }] : [];
  });
}

/**
 * What PowerShell is asked on Windows, where no smaller tool gives these figures without marks of the user's language: every
 * process twice, `ms` apart, and in between the queue of the processor and the paging file. `ms` 0: the processes once, and
 * nothing else (scripts/lib/machine-power.mjs). PowerShell takes about a second to start, so one call does it all, and leaves
 * itself out. Each look begins with its time; times are in 100 ns.
 */
export const windowsQuery = (ms) =>
  [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'function Look { [DateTime]::UtcNow.ToFileTimeUtc()',
    "foreach ($p in Get-CimInstance -Query ('SELECT ProcessId, ParentProcessId, CreationDate, KernelModeTime, UserModeTime, WorkingSetSize, Priority, Name FROM Win32_Process WHERE ProcessId > 0 AND ProcessId <> ' + $PID)) {",
    "'{0} {1} {2} {3} {4} {5} {6}' -f $p.ProcessId, $p.ParentProcessId, $p.CreationDate.ToFileTimeUtc(), ($p.KernelModeTime + $p.UserModeTime), $p.WorkingSetSize, $p.Priority, $p.Name } }",
    '$out = @(Look)',
    ...(ms
      ? [
          `Start-Sleep -Milliseconds ${ms}`,
          "$out += 'queue {0}' -f (Get-CimInstance Win32_PerfRawData_PerfOS_System).ProcessorQueueLength",
          '$os = Get-CimInstance Win32_OperatingSystem',
          "$out += 'paging {0} {1}' -f $os.SizeStoredInPagingFiles, $os.FreeSpaceInPagingFiles",
          '$out += Look',
        ]
      : []),
    // as bytes: names of programs may hold any letter, and the console has a code page
    '$bytes = [Text.Encoding]::UTF8.GetBytes($out -join [char]10)',
    '[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)',
  ].join('\n');

/**
 * The answer to `windowsQuery`. There are no sessions there: the tree of the processes takes their place, and each process
 * leads its own. A parent that is younger than its child is none, but has the number of one that ended. `base` is the base
 * priority: 8 normal, 6 below normal, 4 for what only gets the processor when nobody else wants it.
 */
export function parseWindows(text) {
  const looks = [];
  for (const line of text.split('\n')) {
    if (/^\d+$/.test(line)) looks.push({ at: Number(line) / 1e7, processes: [] });
    const m = /^((?:\d+ ){6})(.+)$/.exec(line);
    if (!m) continue;
    const [pid, ppid, start, cpu, memory, base] = m[1].split(' ').map(Number);
    looks.at(-1)?.processes.push({ pid, ppid, pgid: pid, sid: pid, start, state: '', cpu: cpu / 1e7, memory, base, name: m[2] });
  }
  for (const { processes } of looks) {
    const starts = new Map(processes.map((p) => [p.pid, p.start]));
    // whole milliseconds: 100 ns since 1601 have more digits than a number holds
    for (const p of processes) Object.assign(p, { ppid: starts.get(p.ppid) < p.start ? p.ppid : 0, start: Math.floor(p.start / 1e4) });
  }
  const paging = /^paging (\d+) (\d+)$/m.exec(text);
  const queue = /^queue (\d+)$/m.exec(text);
  return { looks, queue: queue && Number(queue[1]), swapUsed: paging && (Number(paging[1]) - Number(paging[2])) * 1024 };
}

/** The processes of the second of two looks, with the cores that each of them used in between; null when it is missing. */
export function between([before, after]) {
  if (!after) return null;
  const was = new Map(before.processes.map((p) => [`${p.pid} ${p.start}`, p.cpu]));
  return after.processes.map((p) => ({ ...p, cpu: Math.max(0, p.cpu - (was.get(`${p.pid} ${p.start}`) ?? 0)) / (after.at - before.at) }));
}

/**
 * The name of a program on Linux: that of its file (the target of /proc/<pid>/exe). `title`, what ps shows, can be
 * anything the program sets ("npm run build /home/…", "sshd: <account>"), so it only serves where the file cannot be read
 * (another account, the kernel), and up to its first space or colon.
 */
export function programName(exe, title) {
  const name = exe === null ? title.split(/[ :]/)[0] : exe.replace(/ \(deleted\)$/, '');
  return (name.startsWith('/') ? path.posix.basename(name) : name) || '?';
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
 * The verdict of a reading: the worst of its values, with a reason for each one that is not in order. Without the
 * processor, the load or the memory nobody knows whether there is room, so it never says "room" then.
 */
export function verdict(r) {
  const reasons = [];
  let level = 0;
  const add = (l, why) => {
    level = Math.max(level, l);
    reasons.push(why);
  };
  const { cpu: C, loadPerCore: L, queuePerCore: Q, memoryFreeGb: M, disk: D } = LIMITS;
  if (r.cpu === null) add(1, 'processor not measured');
  else if (r.cpu >= C.busy) add(1, `processor ${Math.round(r.cpu * 100)} % in use`);
  if (r.queue !== undefined) {
    // Windows. A single look can catch threads that wait for a moment beside idle cores: the queue counts when the processor is
    // full. Not measured, it keeps nobody waiting, since there is no queue as long as the processor has room
    if (r.queue !== null && r.cpu >= C.busy && r.queue / r.cores >= Q.overloaded) add(2, `${r.queue} threads wait for ${r.cores} cores`);
  } else if (r.load === null) add(1, 'load not measured');
  else {
    const perCore = r.load[0] / r.cores;
    if (perCore >= L.busy) add(perCore >= L.overloaded ? 2 : 1, `load ${round(r.load[0])} on ${r.cores} cores`);
  }
  if (r.memory.available === null) add(1, 'memory not measured');
  else {
    const free = r.memory.available / GB;
    if (free < M.busy) add(free < M.overloaded ? 2 : 1, `${round(free)} GB of memory free`);
  }
  if (r.memory.pressure === 'warn' || r.memory.pressure === 'critical') add(r.memory.pressure === 'critical' ? 2 : 1, `memory pressure: ${r.memory.pressure}`);
  if (r.disk) {
    const used = r.disk.used / (r.disk.used + r.disk.free);
    if (r.disk.free < D.overloadedFreeGb * GB) add(2, `${round(r.disk.free / GB)} GB of disk free`);
    else if (used > D.usedShare && r.disk.free < D.freeGb * GB) add(1, `disk ${Math.round(used * 100)} % used`);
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
/** By their full paths: Windows looks for a program in the working folder too. */
export const WINDOWS_TOOLS = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
export const POWERSHELL = path.win32.join(WINDOWS_TOOLS, 'WindowsPowerShell\\v1.0\\powershell.exe');
export const powershell = (script) => ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script];
/**
 * How a system tool is called. LC_ALL=C: numbers with a point in every language; TZ: times that every reader writes the same.
 * PowerShell takes long to start, and without PSModulePath it finds its own modules also under a PowerShell 7, whose modules
 * it cannot load.
 */
export const toolOptions = (cmd) => ({
  encoding: 'utf8',
  timeout: cmd === POWERSHELL ? 30_000 : 5000,
  windowsHide: true,
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH')), LC_ALL: 'C', TZ: 'UTC' },
});
/** Output of a system tool, or null when it is missing or fails. */
const tool = (cmd, args) => {
  const r = spawnSync(cmd, args, toolOptions(cmd));
  return r.status === 0 ? r.stdout : null;
};
export const SYSTEM = { platform: process.platform, tool, file: (p) => fs.readFileSync(p, 'utf8'), link: (p) => fs.readlinkSync(p) };

function memory({ platform, tool, file }, told) {
  const total = os.totalmem();
  if (platform === 'linux') {
    const m = quiet(() => parseMeminfo(file('/proc/meminfo')));
    const box = containerRoom(file);
    return {
      total: Math.min(total, box?.total ?? total),
      available: m?.available == null ? null : Math.min(m.available, box?.available ?? Infinity),
      swapUsed: m?.swapUsed ?? null,
      pressure: quiet(() => parsePressure(file('/proc/pressure/memory'))),
    };
  }
  if (platform === 'darwin') {
    // by their full paths: a start from cron has no /usr/sbin on its PATH
    const via = (args, parse, cmd = '/usr/sbin/sysctl') => {
      const out = tool(cmd, args);
      return out === null ? null : parse(out);
    };
    return {
      total,
      available: via([], (t) => parseVmStat(t, total), '/usr/bin/vm_stat'),
      swapUsed: via(['-n', 'vm.swapusage'], parseSwapUsage),
      pressure: via(['-n', 'kern.memorystatus_vm_pressure_level'], parsePressureLevel),
    };
  }
  // on Windows this is what can be used at once, without writing anything to the disk first
  return { total, available: os.freemem(), swapUsed: told?.swapUsed ?? null, pressure: null };
}

function disk(dir) {
  const s = quiet(() => fs.statfsSync(dir));
  return s && s.blocks > 0 ? { used: (s.blocks - s.bfree) * s.bsize, free: s.bavail * s.bsize } : null;
}

/** Seconds of processor time of every running program (Linux), by pid. */
const cpuSeconds = ({ file }) => new Map((quiet(() => fs.readdirSync('/proc')) ?? []).filter((d) => /^\d+$/.test(d)).map((d) => [Number(d), quiet(() => parseStatSeconds(file(`/proc/${d}/stat`)))]));

/**
 * Seconds of processor time that a program used between two looks. One that is new in the second look has used all of its time
 * since the first; of one whose time could not be read at first, nothing is known.
 */
const cpuSince = (before, after, pid) => {
  const now = after.get(pid) ?? 0;
  return Math.max(0, now - (before.has(pid) ? (before.get(pid) ?? now) : 0));
};

/**
 * One reading over `ms` milliseconds. On Linux the processor share of a program is measured in that time (`ps` gives the
 * average since the program started); macOS gives a recent average itself. On Windows PowerShell measures them in a second
 * stretch of `ms`, so that its own start is not in the processor's figure. `programs: false` leaves them out (on Windows also
 * the queue and the swap): the rest costs next to nothing, so that scripts/lib/machine-power.mjs can read it every other second.
 */
export async function readLoad({ dir = process.cwd(), ms = 1000, programs: list = true, system = SYSTEM } = {}) {
  const [linux, windows] = [system.platform === 'linux', system.platform === 'win32'];
  const each = linux && list;
  const times = () => (linux ? quiet(() => parseProcStat(system.file('/proc/stat'))) : null) ?? os.cpus();
  const [cpus, programs, t0] = [times(), each ? cpuSeconds(system) : null, performance.now()];
  await new Promise((done) => setTimeout(done, ms));
  const [cpusAfter, programsAfter, seconds] = [times(), each ? cpuSeconds(system) : null, (performance.now() - t0) / 1000];
  const told = windows && list ? parseWindows(system.tool(POWERSHELL, powershell(windowsQuery(ms))) ?? '') : null;
  const ps = windows || !list ? null : system.tool(linux ? 'ps' : '/bin/ps', ['-Ao', 'pid=,pcpu=,rss=,ucomm=']);
  const r = {
    at: new Date().toISOString(),
    platform: system.platform,
    // those of the machine, as its load is, also where this process may use only some of them
    cores: os.cpus().length || os.availableParallelism(),
    cpu: cpuShare(cpus, cpusAfter),
    load: windows ? null : os.loadavg().map((x) => round(x, 2)),
    ...(windows ? { queue: told?.queue ?? null } : {}),
    memory: memory(system, told),
    disk: disk(dir),
    programs: null,
  };
  // on Linux the name of the file, and the time that /proc tells
  const linuxProgram = (p) => {
    const exe = quiet(() => system.link(`/proc/${p.pid}/exe`));
    return { ...p, name: programName(exe, p.name), cpu: cpuSince(programs, programsAfter, p.pid) / seconds };
  };
  const found = ps === null ? between(told?.looks ?? []) : parsePs(ps).map((p) => (linux ? linuxProgram(p) : p));
  if (found) r.programs = topPrograms(found);
  return { ...r, verdict: verdict(r) };
}

const NOT = 'not measured';
const gb = (bytes) => (bytes === null ? NOT : `${round(bytes / GB)} GB`);
const pct = (share) => (share === null ? NOT : `${Math.round(share * 100)} %`);
const ADVICE = { room: 'a heavy job can start', busy: 'no further heavy job', overloaded: 'let running work finish first' };
const headline = ({ level, reasons }) => `${level.toUpperCase()}: ${ADVICE[level]}${reasons.length ? ` (${reasons.join('; ')})` : ''}`;

/** What waits for the processor: the load, or on Windows its queue. */
const waits = (r, load) => (r.queue === undefined ? `load ${r.load ? load(r.load) : NOT}` : `queue ${r.queue ?? NOT}`);

/** The reading for a person. */
export function format(r) {
  const swap = r.memory.swapUsed === null ? `swap ${NOT}` : `swap ${gb(r.memory.swapUsed)}`;
  return [
    headline(r.verdict),
    `  processor  ${pct(r.cpu)} of ${r.cores} cores; ${waits(r, (l) => l.map((x) => round(x)).join(', ') + ' (1, 5, 15 min)')}`,
    `  memory     ${gb(r.memory.available)} free of ${gb(r.memory.total)}; ${swap}; pressure ${r.memory.pressure ?? NOT}`,
    `  disk       ${r.disk ? `${gb(r.disk.free)} free, ${pct(r.disk.used / (r.disk.used + r.disk.free))} used` : NOT}`,
    ...(r.programs ?? []).map((p, i) => `  ${i ? '        ' : 'programs'}   ${p.name}${p.count > 1 ? ` x${p.count}` : ''}: ${round(p.cpu)} cores, ${gb(p.memory)}`),
    ...(r.programs ? [] : [`  programs   ${NOT}`]),
  ].join('\n');
}

/** The reading in one line, for --watch and --wait, with the reasons at its end. */
export function formatLine(r) {
  const top = r.programs?.[0];
  return [
    r.at.slice(11, 19),
    r.verdict.level.padEnd(10),
    `cpu ${pct(r.cpu)}`,
    waits(r, (l) => round(l[0])),
    `memory ${gb(r.memory.available)}${r.memory.available === null ? '' : ' free'}`,
    `disk ${gb(r.disk?.free ?? null)} free`,
    ...(top ? [`${top.name} ${round(top.cpu)} cores`] : []),
    ...(r.verdict.reasons.length ? [`(${r.verdict.reasons.join('; ')})`] : []),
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
      if (o.mode !== 'once') throw new Error('use one of --watch and --wait, and only once');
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
    await onReading(r);
    inRow = r.verdict.level === 'room' ? inRow + 1 : 0;
    if (inRow === 2) return true;
    if (now() >= end) return false;
    await sleep(Math.min(10_000, Math.max(0, end - now())));
  }
}

/**
 * Says something on `fd` (1 or 2) through a small program of its own. The system stops whoever writes into a full pipe or a paused
 * terminal until somebody reads there, and whoever waits has a time to keep and signals to hear. When nobody reads for `ms`, or
 * `during` stops the message, it is lost. `during` gets the function that stops it and returns the one that ends this. Resolves
 * when it is over.
 */
export const tell = (fd, line, ms, during = () => () => {}) =>
  new Promise((done) => {
    const [file, ...args] = process.platform === 'win32' ? [process.execPath, '-e', 'console.log(process.argv[1])', '--', line] : ['/bin/sh', '-c', 'printf "%s\\n" "$1"', 'sh', line];
    let teller;
    try {
      teller = spawn(file, args, { stdio: ['ignore', fd, 'ignore'], timeout: ms, killSignal: 'SIGKILL' });
    } catch {
      return done(); // without the memory for another program it throws
    }
    const off = during(() => teller.kill('SIGKILL'));
    const over = () => done(off());
    teller.on('error', over).on('exit', over);
  });
