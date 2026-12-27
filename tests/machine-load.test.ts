import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  cpuShare,
  format,
  formatLine,
  GB,
  parseArgs,
  parseMeminfo,
  parsePressure,
  parsePressureLevel,
  parsePs,
  parseStatSeconds,
  parseSwapUsage,
  parseVmStat,
  readLoad,
  topPrograms,
  verdict,
  waitForRoom,
} from '../scripts/lib/machine-load.mjs';
import type { Level, Reading, System } from '../scripts/lib/machine-load.mjs';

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
  tool: (cmd, args) => {
    const key = [cmd, ...args].at(-1)!;
    const out: Record<string, string | null> = {
      vm_stat: VM_STAT,
      'vm.swapusage': 'total = 2048.00M  used = 1536.00M  free = 512.00M  (encrypted)\n',
      'kern.memorystatus_vm_pressure_level': '2\n',
      'pid=,pcpu=,rss=,comm=': '  101  180.5 1048576 /Applications/Blender.app/Contents/MacOS/Blender\n  102   20.0  524288 /opt/homebrew/Cellar/node@22/22.23.5/bin/node\n  103   10.0  524288 node\n',
      ...over,
    };
    return out[key] ?? null;
  },
});
const reading = (o: { load?: number; free?: number; pressure?: Reading['memory']['pressure']; disk?: Reading['disk'] } = {}) => ({
  cores: 4,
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

  it('keeps the name of a program, never its path, and puts equal names together', () => {
    const list = parsePs(' 1  50.0 1024 /Applications/My Tools/node\n 2  25,5 1024 node\n 3 0.0 1024 idle\nnot a line\n');
    expect(list.map((p) => p.name)).toEqual(['node', 'node', 'idle']);
    expect(topPrograms(list)).toEqual([{ name: 'node', count: 2, cpu: 0.755, memory: 2 * 1024 * 1024 }]);
  });
});

describe('machine load: the verdict', () => {
  const level = (o: Parameters<typeof reading>[0]) => verdict(reading(o)).level;

  it('is the worst of load, memory and disk, with its reasons', () => {
    expect(verdict(reading())).toEqual({ level: 'room', reasons: [] });
    expect([5.9, 6, 11.9, 12].map((load) => level({ load }))).toEqual(['room', 'busy', 'busy', 'overloaded']);
    expect([5, 4.5, 1.7, 1.5].map((free) => level({ free }))).toEqual(['room', 'busy', 'busy', 'overloaded']);
    expect((['normal', 'warn', 'critical'] as const).map((pressure) => level({ pressure }))).toEqual(['room', 'busy', 'overloaded']);
    expect(
      [
        { used: 80, free: 20 },
        { used: 81, free: 19 },
        { used: 10, free: 1.9 },
      ].map((d) => level({ disk: { used: d.used * GB, free: d.free * GB } })),
    ).toEqual(['room', 'busy', 'overloaded']);
    expect(verdict(reading({ load: 13, free: 4 })).reasons).toEqual(['load 13 on 4 cores', '4 GB of memory free']);
  });

  it('never says there is room without the load and the memory', () => {
    const nothing = { cores: 4, load: null, memory: { total: 16 * GB, available: null, swapUsed: null, pressure: null }, disk: null };
    expect(verdict(nothing)).toEqual({ level: 'busy', reasons: ['load not measured', 'memory not measured'] });
    expect(verdict({ ...reading(), disk: null })).toEqual({ level: 'room', reasons: [] });
  });
});

describe('machine load: a whole reading', () => {
  it('on a Mac takes everything from its own tools', async () => {
    const r = await readLoad({ ms: 5, system: mac() });
    expect(r.memory).toMatchObject({ swapUsed: 1.5 * GB, pressure: 'warn' });
    expect(r.programs!.map((p) => [p.name, p.count, Math.round(p.cpu * 100) / 100])).toEqual([
      ['Blender', 1, 1.81],
      ['node', 2, 0.3],
    ]);
    expect(r.verdict.level).not.toBe('room');
    expect(format(r) + JSON.stringify(r)).not.toMatch(/Applications|homebrew/);
  });

  it('says "not measured" when a tool is missing, and invents no figure', async () => {
    const r = await readLoad({ ms: 5, system: mac({ vm_stat: null, 'vm.swapusage': null, 'kern.memorystatus_vm_pressure_level': null, 'pid=,pcpu=,rss=,comm=': null }) });
    expect(r.memory).toMatchObject({ available: null, swapUsed: null, pressure: null });
    expect(r.programs).toBeNull();
    expect(format(r).match(/not measured/g)!.length).toBeGreaterThanOrEqual(4);
    expect(formatLine(r)).toContain('memory not measured free');
  });

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')('measures this machine', async () => {
    const r = await readLoad({ ms: 200 });
    expect(r.memory.available).toBeGreaterThan(0);
    expect(r.memory.available).toBeLessThanOrEqual(r.memory.total);
    expect(r.disk!.free).toBeGreaterThan(0);
    expect(r.load).toHaveLength(3);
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
    const r = spawnSync(process.execPath, ['scripts/load.mjs', '--what'], { encoding: 'utf8' });
    expect([r.status, r.stdout]).toEqual([2, '']);
    expect(r.stderr).toContain('unknown option "--what"');
  });

  it('prints one JSON object', () => {
    const r = JSON.parse(execFileSync(process.execPath, ['scripts/load.mjs', '--json'], { encoding: 'utf8' })) as Reading;
    expect(['room', 'busy', 'overloaded']).toContain(r.verdict.level);
  });

  it('ends quietly when the reader of --watch goes away', () => {
    const r = spawnSync('sh', ['-c', '"$0" scripts/load.mjs --watch 0.1 | head -n 1', process.execPath], { encoding: 'utf8', timeout: 20_000 });
    expect(r.stdout.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toBe('');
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
