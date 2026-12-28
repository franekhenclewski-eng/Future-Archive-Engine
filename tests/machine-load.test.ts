import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  between,
  containerRoom,
  cpuShare,
  format,
  formatLine,
  GB,
  parseArgs,
  parseMeminfo,
  parsePressure,
  parsePressureLevel,
  parseProcStat,
  parsePs,
  parseStatSeconds,
  parseSwapUsage,
  parseVmStat,
  parseWindows,
  POWERSHELL,
  programName,
  readLoad,
  toolOptions,
  topPrograms,
  verdict,
  waitForRoom,
  windowsQuery,
} from '../scripts/lib/machine-load.mjs';
import type { Level, Reading, System } from '../scripts/lib/machine-load.mjs';

/** A short reading that still sees the clock of the processor go on: it ticks every 10 ms on Linux, every 16 ms on Windows. */
const MS = 50;

/** The form of `vm_stat` on an Apple silicon Mac with 16 GB (16 KB pages); the figures are made up. */
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                5021.
Pages active:                            301234.
Pages inactive:                          298765.
Pages speculative:                         1200.
Pages throttled:                              0.
Pages wired down:                        131072.
Pages purgeable:                          32768.
"Translation faults":                 912345678.
Pages copy-on-write:                   12345678.
File-backed pages:                       190000.
Anonymous pages:                         360448.
Pages stored in compressor:              400000.
Pages occupied by compressor:             65536.
Swapins:                                      0.
`;
const mac = (over: Record<string, string | null> = {}): System => ({
  platform: 'darwin',
  file: (p) => {
    throw new Error(`no ${p} on a Mac`);
  },
  link: (p) => {
    throw new Error(`no ${p} on a Mac`);
  },
  tool: (cmd, args) => {
    // by their full paths: a start from cron has no /usr/sbin on its PATH
    if (!['/usr/sbin/sysctl', '/usr/bin/vm_stat', '/bin/ps'].includes(cmd)) return null;
    const key = args.at(-1) ?? cmd;
    const out: Record<string, string | null> = {
      '/usr/bin/vm_stat': VM_STAT,
      'vm.swapusage': 'total = 2048.00M  used = 1536.00M  free = 512.00M  (encrypted)\n',
      'kern.memorystatus_vm_pressure_level': '2\n',
      // ucomm is the name of the program's file; comm would be its first argument, which a program can set to anything
      'pid=,pcpu=,rss=,ucomm=': '  101  180.5 1048576 Blender\n  102   20.0  524288 node\n  103   10.0  524288 node\n  104    0.0       9 Google Chrome He\n',
      ...over,
    };
    return out[key] ?? null;
  },
});
/** The form of the answer to `windowsQuery(1000)`; the figures are made up. Between the two looks lies one second. */
const WINDOWS = `134428599900000000
4 0 134428000000000000 90000000000 40960 8 System
700 4 134428000010000000 100000000 9000000 8 svchost.exe
900 700 134428599800000000 15000000 1073741824 4 Blender Launcher.exe
901 900 134428599700000000 30000000 524288000 8 node.exe
902 700 134428599850000000 50000000 104857600 6 node.exe
queue 9
paging 2097152 1048576
134428599910000000
4 0 134428000000000000 90000000000 40960 8 System
700 4 134428000010000000 105000000 9000000 8 svchost.exe
900 700 134428599800000000 40000000 1073741824 4 Blender Launcher.exe
901 900 134428599700000000 35000000 524288000 8 node.exe
902 700 134428599850000000 50000000 104857600 6 node.exe
903 902 134428599905000000 2500000 104857600 6 node.exe`;
const windows = (answer: string | null, calls: string[] = []): System => ({
  platform: 'win32',
  file: (p) => {
    throw new Error(`no ${p} on Windows`);
  },
  link: (p) => {
    throw new Error(`no ${p} on Windows`);
  },
  tool: (cmd, args) => {
    calls.push(cmd);
    return cmd === POWERSHELL && args.at(-1) === windowsQuery(MS) ? answer : null;
  },
});
const reading = (o: { cpu?: number | null; load?: number; free?: number; pressure?: Reading['memory']['pressure']; disk?: Reading['disk'] } = {}) => ({
  cores: 4,
  cpu: o.cpu === undefined ? 0.2 : o.cpu,
  load: [o.load ?? 1, 1, 1],
  memory: { total: 16 * GB, available: (o.free ?? 10) * GB, swapUsed: 0, pressure: o.pressure ?? null },
  disk: o.disk === undefined ? { used: 50 * GB, free: 50 * GB } : o.disk,
});

describe('machine load: what the system says', () => {
  it('counts the processor in use between two readings', () => {
    const cpu = (busy: number, idle: number) => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }];
    expect(cpuShare(cpu(100, 100), cpu(175, 125))).toBe(0.75);
    expect(cpuShare(cpu(100, 100), cpu(100, 100))).toBeNull();
  });

  it('counts the time in which a Linux processor only waits for the disk as idle', () => {
    const stat = (busy: number, idle: number, disk: number) => `cpu  ${busy} 0 0 ${idle} ${disk} 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\n`;
    // 5 % work, 5 % idle, 90 % waiting for the disk
    expect(cpuShare(parseProcStat(stat(100, 100, 100))!, parseProcStat(stat(105, 105, 190))!)).toBeCloseTo(0.05);
    expect(cpuShare(parseProcStat('cpu  10 5 5 80 0 1 1 8 0 0')!, parseProcStat('cpu  20 10 10 80 0 2 2 16 0 0')!)).toBe(1);
    expect(['', 'cpu0 1 2 3 4 5\n', 'cpu  1 2 3\n'].map(parseProcStat)).toEqual([null, null, null]);
  });

  it('counts the cores of the machine, whose load it reads, not those that this process may use', { skip: process.platform !== 'linux' || os.cpus().length < 2, timeout: 60_000 }, (test) => {
    const tool = path.join(import.meta.dirname, '..', 'scripts', 'load.mjs');
    const r = spawnSync('taskset', ['-c', '0', process.execPath, tool, '--json'], { encoding: 'utf8' });
    // a Linux without taskset, or one where core 0 is not this process's to take, cannot show it
    if (r.error || r.status !== 0) test.skip();
    expect(JSON.parse(r.stdout).cores).toBe(os.cpus().length);
  });

  it('reads Linux: MemAvailable (not MemFree), swap, and the time programs waited for memory', () => {
    const m = 'MemTotal:       16473216 kB\nMemFree:          200000 kB\nMemAvailable:   14261464 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n';
    expect(parseMeminfo(m)).toEqual({ available: 14261464 * 1024, swapUsed: GB });
    expect(parseMeminfo('MemFree: 1 kB\n')).toEqual({ available: null, swapUsed: null });
    const psi = (some: string, full: string) => `some avg10=${some} avg60=0.00 avg300=0.00 total=1\nfull avg10=${full} avg60=0.00 avg300=0.00 total=1\n`;
    expect([psi('0.00', '0.00'), psi('12.50', '3.00'), psi('60.00', '25.00'), ''].map(parsePressure)).toEqual(['normal', 'warn', 'critical', null]);
  });

  it('reads the processor time of a program whose name holds spaces and brackets', () => {
    expect(parseStatSeconds('42 (a (b) c) S 1 42 42 0 -1 4194304 100 0 0 0 250 50 0 0 20 0 1 0 100 1000 10')).toBe(3);
  });

  it('reads macOS: memory as Activity Monitor counts it, not the empty pages', () => {
    // (360448 - 32768 + 131072 + 65536) pages of 16 KB are 8 GB in use
    expect(parseVmStat(VM_STAT, 16 * GB)).toBe(8 * GB);
    expect(parseVmStat(VM_STAT.replace(/^Anonymous.*\n/m, ''), 16 * GB)).toBeNull();
    expect(parseSwapUsage('total = 2048.00M  used = 1536.00M  free = 512.00M  (encrypted)')).toBe(1.5 * GB);
    expect(['1\n', '2\n', '4\n', 'x'].map(parsePressureLevel)).toEqual(['normal', 'warn', 'critical', null]);
  });

  it('puts programs of the same name together', () => {
    const list = parsePs(' 1  50.0 1024 node\n 2  25,5 1024 node\n 3 0.0 1024 idle\nnot a line\n');
    expect(list).toHaveLength(3);
    expect(topPrograms(list)).toEqual([{ name: 'node', count: 2, cpu: 0.755, memory: 2 * 1024 * 1024 }]);
  });
});

describe('machine load: what Windows says', () => {
  it('reads both looks, the queue and the paging file', () => {
    const { looks, queue, swapUsed } = parseWindows(WINDOWS);
    expect([looks.length, looks[1]!.at - looks[0]!.at, queue, swapUsed]).toEqual([2, 1, 9, GB]);
    expect(looks[0]!.processes[2]).toEqual({ ...{ pid: 900, ppid: 700, pgid: 900, sid: 900, start: 13442859980000, state: '' }, ...{ cpu: 1.5, memory: GB, base: 4, name: 'Blender Launcher.exe' } });
    // 901 is older than 900: its parent ended, and 900 got the number of that one
    expect(looks[0]!.processes.map((p) => p.ppid)).toEqual([0, 4, 700, 0, 700]);
    // a part of the answer is no reason to lose the rest, and an error message is no figure
    expect(parseWindows('134428599900000000\nqueue \npaging  \nGet-CimInstance : Access denied')).toEqual({ looks: [{ at: 13442859990, processes: [] }], queue: null, swapUsed: null });
    expect(parseWindows('')).toEqual({ looks: [], queue: null, swapUsed: null });
  });

  it('counts the processor time between the looks, of a program that is new since the first one from its beginning', () => {
    const cores = Object.fromEntries(between(parseWindows(WINDOWS).looks)!.map((p) => [p.pid, p.cpu]));
    expect(cores).toEqual({ 4: 0, 700: 0.5, 900: 2.5, 901: 0.5, 902: 0, 903: 0.25 });
    // the number of a program that ended was given away: the new one has used nothing of what the old one had
    const again = WINDOWS.replace(/903 902 (\d+) 2500000/, '901 902 $1 2500000').replace(/^901 900 (\d+) 35000000.*\n/m, '');
    expect(between(parseWindows(again).looks)!.find((p) => p.pid === 901)!.cpu).toBe(0.25);
    expect(between(parseWindows(windowsQuery(0)).looks)).toBeNull();
  });

  it('judges by the processor, its queue, the memory and the disk; the missing load is nothing that was not measured', () => {
    const at = (cpu: number | null, queue: number | null, free = 10) => verdict({ ...reading({ cpu, free }), load: null, queue });
    expect(at(0.2, 0)).toEqual({ level: 'room', reasons: [] });
    expect(at(0.2, null)).toEqual({ level: 'room', reasons: [] });
    expect(at(1, 7).level).toBe('busy');
    expect(at(1, 8)).toEqual({ level: 'overloaded', reasons: ['processor 100 % in use', '8 threads wait for 4 cores'] });
    // one look at the queue can catch many threads that wait for a moment beside idle cores
    expect(at(0.3, 30).level).toBe('room');
    expect([at(0.2, 0, 4).level, at(0.2, 0, 1).level, at(null, 0).level]).toEqual(['busy', 'overloaded', 'busy']);
  });

  it('takes everything from one call, and says which figures it does not get', async () => {
    const calls: string[] = [];
    const r = await readLoad({ ms: MS, system: windows(WINDOWS, calls) });
    expect(calls).toEqual([POWERSHELL]);
    expect(r).toMatchObject({ platform: 'win32', load: null, queue: 9, memory: { swapUsed: GB, pressure: null } });
    expect(r.programs![0]).toEqual({ name: 'Blender Launcher.exe', count: 1, cpu: 2.5, memory: GB });
    expect(format(r)).toMatch(/cores; queue 9\n.* swap 1 GB; pressure not measured\n/);
    expect(formatLine(r)).toMatch(/ queue 9 .* Blender Launcher\.exe 2\.5 cores/);
    // names only: no number of a process and no parent
    expect(r.programs!.map((p) => Object.keys(p).join())).toEqual(Array(3).fill('name,count,cpu,memory'));

    const none = await readLoad({ ms: MS, system: windows(null) });
    expect([none.queue, none.programs, none.memory.swapUsed]).toEqual([null, null, null]);
    expect(format(none).match(/not measured/g)).toHaveLength(4);
    expect(none.verdict.reasons.join()).not.toMatch(/load|queue/);
  });

  it('starts no program for the short reading that `npm run power` makes every other second', async () => {
    const calls: string[] = [];
    const r = await readLoad({ ms: MS, programs: false, system: windows(WINDOWS, calls) });
    expect([calls, r.queue, r.programs, r.memory.available! > 0]).toEqual([[], null, null, true]);
  });

  it('asks with full paths, whole numbers and no double quote, and not with the modules of another PowerShell', () => {
    expect(POWERSHELL).toMatch(/^[A-Z]:\\\w+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    for (const ms of [0, 1000]) expect(windowsQuery(ms)).not.toMatch(/["`]/);
    expect([windowsQuery(0), windowsQuery(9)].map((q) => q.includes('Start-Sleep'))).toEqual([false, true]);
    vi.stubEnv('PSModulePath', 'elsewhere');
    try {
      expect(toolOptions(POWERSHELL)).toMatchObject({ timeout: 30_000, windowsHide: true, env: expect.not.objectContaining({ PSModulePath: expect.anything() }) });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('machine load: a container on Linux', () => {
  // the limit is on the inner group; the one above has none (cgroup v1 writes a huge number there, v2 "max")
  const v1: Record<string, string> = {
    '/proc/self/cgroup': '9:name=systemd:/\n4:memory:/box/shell\n0::/\n',
    '/sys/fs/cgroup/memory/box/shell/memory.limit_in_bytes': `${12 * GB}\n`,
    '/sys/fs/cgroup/memory/box/shell/memory.usage_in_bytes': `${10 * GB}\n`,
    '/sys/fs/cgroup/memory/box/shell/memory.stat': `cache 1\ninactive_file 5\ntotal_inactive_file ${GB}\ntotal_active_file ${GB / 2}\n`,
    '/sys/fs/cgroup/memory/box/memory.limit_in_bytes': '9223372036854771712\n',
    '/sys/fs/cgroup/memory/box/memory.usage_in_bytes': `${11 * GB}\n`,
  };
  const v2: Record<string, string> = {
    '/proc/self/cgroup': '0::/\n',
    '/sys/fs/cgroup/memory.max': `${4 * GB}\n`,
    '/sys/fs/cgroup/memory.current': `${3 * GB}\n`,
    '/sys/fs/cgroup/memory.stat': `anon 1\ninactive_file ${GB / 2}\nactive_file 0\n`,
  };
  const from = (files: Record<string, string>) => (p: string) => {
    if (files[p] === undefined) throw new Error(`no ${p}`);
    return files[p];
  };

  it('has what its limit leaves, with the file cache that can go', () => {
    expect(containerRoom(from(v1))).toEqual({ total: 12 * GB, available: 3.5 * GB });
    expect(containerRoom(from(v2))).toEqual({ total: 4 * GB, available: 1.5 * GB });
    expect(containerRoom(from({ ...v2, '/sys/fs/cgroup/memory.max': 'max\n' }))).toBeNull();
    expect(containerRoom(from({}))).toBeNull();
  });

  it('is limited by the group that leaves the least, also one above its own', () => {
    const outer = { ...v1, '/sys/fs/cgroup/memory/box/memory.limit_in_bytes': `${12.5 * GB}\n`, '/sys/fs/cgroup/memory/box/memory.stat': '' };
    expect(containerRoom(from(outer))).toEqual({ total: 12.5 * GB, available: 1.5 * GB });
  });

  it('judges by the smaller of the machine and the container', async () => {
    const at = async (freeGb: number) => {
      const file = from({ ...v1, '/proc/meminfo': `MemAvailable: ${(freeGb * GB) / 1024} kB\n` });
      return (await readLoad({ ms: MS, system: { platform: 'linux', tool: () => '', file, link: file } })).memory.available;
    };
    expect([await at(9), await at(2)]).toEqual([3.5 * GB, 2 * GB]);
  });

  it('counts what a program used during the reading, of one that starts in it from its beginning', async () => {
    // ticks of 10 ms at the first look and at the second; 11 is another program with the number of one that ended
    const ticks: Record<string, [number | null, number]> = { 10: [500, 550], 11: [90_000, 20], 12: [null, 70_000], 13: [0, 80] };
    const looks = [
      ['10', '11', '12'],
      ['10', '11', '12', '13'],
    ];
    let look = -1;
    const readdir = vi.spyOn(fs, 'readdirSync').mockImplementation((() => looks[++look]) as never);
    const file = (p: string) => {
      const used = ticks[p.split('/')[2]!]?.[look as 0 | 1];
      if (used === undefined || used === null || !p.endsWith('/stat')) throw new Error(`cannot read ${p}`);
      return `1 (x) R 1 1 1 0 -1 0 0 0 0 0 ${used} 0 0 0 20 0 1 0 5 0 0`;
    };
    const tool = () => Object.keys(ticks).map((pid) => `${pid} 1.0 1000 p${pid}`).join('\n'); // prettier-ignore
    try {
      const link = () => {
        throw new Error('of another account');
      };
      const { programs } = await readLoad({ ms: 100, system: { platform: 'linux', tool, file, link } });
      // nothing is known of 11 and 12; 0.8 s and 0.5 s of processor time in the same stretch
      expect(programs!.map((p) => p.name)).toEqual(['p13', 'p10']);
      expect(programs![0]!.cpu / programs![1]!.cpu).toBeCloseTo(1.6, 1);
    } finally {
      readdir.mockRestore();
    }
  });

  it('names a program by its file, never by the title it gives itself', () => {
    expect(programName('/usr/local/bin/node', 'job: someone@pla')).toBe('node');
    expect(programName('/opt/tool (deleted)', 'x')).toBe('tool');
    // the file of a program of another account cannot be read: its title up to the first space or colon
    const titles = ['npm run build /h', 'sshd: someone', 'kworker/0:1-ev', '/srv/x/tool', 'node', ': x'];
    expect(titles.map((t) => programName(null, t))).toEqual(['npm', 'sshd', 'kworker/0', 'tool', 'node', '?']);
  });
});

describe('machine load: the verdict', () => {
  const level = (o: Parameters<typeof reading>[0]) => verdict(reading(o)).level;

  it('is the worst of load, memory and disk, with its reasons', () => {
    expect(verdict(reading())).toEqual({ level: 'room', reasons: [] });
    expect([3.9, 4, 11.9, 12].map((load) => level({ load }))).toEqual(['room', 'busy', 'busy', 'overloaded']);
    expect([5, 4.9, 1.5, 1.4].map((free) => level({ free }))).toEqual(['room', 'busy', 'busy', 'overloaded']);
    expect((['normal', 'warn', 'critical'] as const).map((pressure) => level({ pressure }))).toEqual(['room', 'busy', 'overloaded']);
    // 96 % of a small disk is a reason to clean up; 96 % of 2 TB leaves 80 GB
    const disks = [
      { used: 95, free: 5 },
      { used: 96, free: 4 },
      { used: 1920, free: 80 },
      { used: 10, free: 1.9 },
    ];
    expect(disks.map((d) => level({ disk: { used: d.used * GB, free: d.free * GB } }))).toEqual(['room', 'busy', 'room', 'overloaded']);
    expect(verdict(reading({ load: 13, free: 4 })).reasons).toEqual(['load 13 on 4 cores', '4 GB of memory free']);
  });

  it('sees a job that has just started, before the load average does', () => {
    expect([0.84, 0.85, 1].map((cpu) => level({ cpu, load: 0.6 }))).toEqual(['room', 'busy', 'busy']);
    expect(verdict(reading({ cpu: 0.97 })).reasons).toEqual(['processor 97 % in use']);
  });

  it('never says there is room without the processor, the load and the memory', () => {
    const nothing = { cores: 4, cpu: null, load: null, memory: { total: 16 * GB, available: null, swapUsed: null, pressure: null }, disk: null };
    expect(verdict(nothing)).toEqual({ level: 'busy', reasons: ['processor not measured', 'load not measured', 'memory not measured'] });
    expect(verdict({ ...reading(), disk: null })).toEqual({ level: 'room', reasons: [] });
  });
});

describe('machine load: a whole reading', () => {
  it('on a Mac takes everything from its own tools', async () => {
    const r = await readLoad({ ms: MS, system: mac() });
    expect(r.memory).toMatchObject({ swapUsed: 1.5 * GB, pressure: 'warn' });
    expect(r.programs!.map((p) => [p.name, p.count, Math.round(p.cpu * 100) / 100])).toEqual([
      ['Blender', 1, 1.81],
      ['node', 2, 0.3],
    ]);
    expect(r.verdict.level).not.toBe('room');
  });

  it('says "not measured" when a tool is missing, and invents no figure', async () => {
    const r = await readLoad({ ms: MS, system: mac({ '/usr/bin/vm_stat': null, 'vm.swapusage': null, 'kern.memorystatus_vm_pressure_level': null, 'pid=,pcpu=,rss=,ucomm=': null }) });
    expect(r.memory).toMatchObject({ available: null, swapUsed: null, pressure: null });
    expect(r.programs).toBeNull();
    expect(format(r).match(/not measured/g)!.length).toBeGreaterThanOrEqual(4);
    // a line of --wait says what it waits for: a full disk or a missing value does not go away by itself
    expect(formatLine(r)).toMatch(/ \(.*memory not measured.*\)$/);
  });

  it('has no figure of Windows on the other systems', async () => {
    expect(Object.keys(await readLoad({ ms: MS, system: mac() }))).toEqual(['at', 'platform', 'cores', 'cpu', 'load', 'memory', 'disk', 'programs', 'verdict']);
  });

  it('measures this machine', { timeout: 60_000 }, async () => {
    const r = await readLoad({ ms: 200 });
    expect(r.memory.available).toBeGreaterThan(0);
    expect(r.memory.available).toBeLessThanOrEqual(r.memory.total);
    expect(r.disk!.free).toBeGreaterThan(0);
    if (process.platform === 'win32') expect([r.load, typeof r.queue, typeof r.memory.swapUsed]).toEqual([null, 'number', 'number']);
    else expect(r.load).toHaveLength(3);
    expect(r.programs).not.toBeNull();
    // no program uses more than the machine has (a margin for the time between two readings of /proc)
    for (const p of r.programs!) expect(p.cpu).toBeLessThan(r.cores * 1.5);
  });
});

describe('machine load: the command', () => {
  it('knows its options and refuses the rest', () => {
    expect(parseArgs([])).toEqual({ mode: 'once', seconds: 5, minutes: 30, json: false });
    expect(parseArgs(['--watch', '--json'])).toMatchObject({ mode: 'watch', seconds: 5, json: true });
    expect(parseArgs(['--wait', '90'])).toMatchObject({ mode: 'wait', minutes: 90 });
    for (const bad of [['--what'], ['--watch', '0'], ['--wait', 'long'], ['--watch', '--wait']]) expect(() => parseArgs(bad), bad.join(' ')).toThrow();
    for (const two of [
      ['--watch', '--wait'],
      ['--wait', '--wait'],
      ['--watch', '3', '--watch'],
    ])
      expect(() => parseArgs(two)).toThrow('use one of --watch and --wait, and only once');
    const r = spawnSync(process.execPath, ['scripts/load.mjs', '--what'], { encoding: 'utf8' });
    expect([r.status, r.stdout]).toEqual([2, '']);
    expect(r.stderr).toContain('unknown option "--what"');
  });

  it('prints one JSON object', { timeout: 60_000 }, () => {
    const r = JSON.parse(execFileSync(process.execPath, ['scripts/load.mjs', '--json'], { encoding: 'utf8' })) as Reading;
    expect(['room', 'busy', 'overloaded']).toContain(r.verdict.level);
  });

  it('ends quietly when the reader of --watch goes away', { timeout: 60_000 }, async () => {
    const child = spawn(process.execPath, ['scripts/load.mjs', '--watch', '0.1'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 50_000 });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    const [line] = (await once(child.stdout, 'data')) as [Buffer];
    child.stdout.destroy();
    expect([(await once(child, 'close'))[0], String(line).trim().split('\n').length, err]).toEqual([0, 1, '']);
  });

  it('does not say that there is room when the reader of --wait goes away', { timeout: 60_000 }, async () => {
    // so short a wait has one reading, and room needs two in a row
    const child = spawn(process.execPath, ['scripts/load.mjs', '--wait', '0.0001'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 50_000 });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.stdout.destroy();
    expect([(await once(child, 'close'))[0], err]).toEqual([3, 'no room after 0.0001 min\n']);
  });

  // regression: its line stopped it until somebody read there, beyond its time and with the exit code still to give
  it.skipIf(process.platform === 'win32').each([
    ['its time is over', null, 3],
    ['SIGTERM', 'SIGTERM', 143],
  ] as const)('ends as it should while nobody reads what --wait says: %s', { timeout: 60_000 }, async (_how, signal, code) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'load-test-'));
    const name = path.join(folder, 'pipe');
    spawnSync('mkfifo', [name]);
    const reader = fs.openSync(name, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    const writer = fs.openSync(name, 'w');
    for (const size of [4096, 1])
      try {
        for (;;) fs.writeSync(reader, Buffer.alloc(size));
      } catch (e) {
        expect(e).toMatchObject({ code: 'EAGAIN' });
      }
    const child = spawn(process.execPath, ['scripts/load.mjs', '--wait', signal ? '30' : '0.0001'], { stdio: ['ignore', writer, writer], timeout: 40_000, killSignal: 'SIGKILL', detached: true });
    const closed = once(child, 'close');
    if (signal) {
      // its first line waits for a reader by now
      const told = () =>
        spawnSync('ps', ['-A', '-o', 'pgid=,args='], { encoding: 'utf8' })
          .stdout.split('\n')
          .some((l) => l.trim().startsWith(`${child.pid} /bin/sh`));
      await vi.waitUntil(told, { timeout: 30_000, interval: 100 });
      child.kill(signal);
    }
    expect((await closed)[0]).toBe(code);
    for (const fd of [reader, writer]) fs.closeSync(fd);
    fs.rmSync(folder, { recursive: true });
  });

  it('waits for two readings in a row with room, and gives up in time', async () => {
    const run = async (levels: Level[], minutes: number) => {
      let [t, i] = [0, 0];
      const read = async () => ({ verdict: { level: levels[Math.min(i++, levels.length - 1)]!, reasons: [] } });
      const room = await waitForRoom({ minutes, read, now: () => t, sleep: async (ms) => (t += ms) });
      return { room, readings: i, waited: t };
    };
    expect(await run(['busy', 'room', 'busy', 'room', 'room'], 5)).toEqual({ room: true, readings: 5, waited: 40_000 });
    expect(await run(['overloaded'], 1)).toEqual({ room: false, readings: 7, waited: 60_000 });
  });
});
