// Lock owners across machine boots (src/pipeline/dir-lock.ts bootId): every cloud container has the host name `vm`, the
// same PID namespace and boots the same way, so a lock or a `running` run record from the previous container can match
// a live pid and start time here. An owner of this host name whose boot differs from this machine's has ended.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIR_LOCK_FILE, bootId, bootsDiffer, dirLockOwnerEnded, processStart, staleDirLock, tryDirLockSync, withDirLockSync, type DirLockOwner } from '../src/pipeline/dir-lock.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-dir-lock-boot-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const PID_NS = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
/** the parent process (running), as an owner of this host and namespace */
const live = (o: Partial<DirLockOwner> = {}): DirLockOwner => {
  const started = processStart(process.ppid);
  return { pid: process.ppid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}), ...o };
};
const otherBoot = () => (bootId().startsWith('b') ? 'b0123456789abcdef' : `t${Number(bootId().slice(1)) - 3600}`);
/**
 * The lock module as a process of a host with a kernel boot id loads it, on any host: boot_id reads as a fixed id. Only
 * a kernel boot id tells another boot (a boot time never does), so this is how macOS and Windows test it too.
 */
const onKernelBootHost = async () => {
  const read = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) =>
    file === '/proc/sys/kernel/random/boot_id' ? '3b8e5f0c-6a1d-4c2e-9f7a-0d4b2c6e8a15\n' : read(file, opts as never)) as typeof fs.readFileSync);
  vi.resetModules();
  return import('../src/pipeline/dir-lock.js');
};

describe('lock owners and machine boots', () => {
  it('gives this machine one boot id: a hash of the kernel boot id on Linux, else the boot time', () => {
    const id = bootId();
    expect(id).toBe(bootId());
    if (fs.existsSync('/proc/sys/kernel/random/boot_id')) {
      const raw = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      expect(id).toBe(`b${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)}`);
      expect(id).not.toContain(raw.slice(0, 8)); // a committed run record never carries the raw id
    } else expect(id).toMatch(/^t\d+$/);
  });

  it('never calls two boot times different (a step of the clock moves them), nor an unknown boot', () => {
    expect(bootsDiffer('t1000', 't1010')).toBe(false);
    expect(bootsDiffer('t1000', 't4600')).toBe(false); // an hour apart: a reboot, or a step of the wall clock
    expect(bootsDiffer('b01', 'b01')).toBe(false);
    expect(bootsDiffer('b01', 'b02')).toBe(true);
    expect(bootsDiffer(undefined, 'b02')).toBe(false);
    expect(bootsDiffer('b01', 't1000')).toBe(false); // kinds differ: not comparable
  });

  it('counts an owner of this host name from another boot as ended, even with a live pid and start time', async () => {
    const lock = await onKernelBootHost();
    const fromBefore = live({ bootId: 'b0123456789abcdef' });
    expect(lock.staleDirLock(fromBefore)).toBe(true);
    expect(lock.dirLockOwnerEnded(fromBefore, fromBefore)).toBe(true); // even while it still "holds" the lock
    // another PID namespace too: the boot decides first
    expect(lock.dirLockOwnerEnded({ ...fromBefore, pidNs: 'pid:[1]' }, fromBefore)).toBe(true);
  });

  it('never counts an owner of this boot with a live pid as ended; one without a boot id is checked as before', () => {
    const now = live({ bootId: bootId() });
    expect(staleDirLock(now)).toBe(false);
    expect(dirLockOwnerEnded(now, undefined)).toBe(false);
    const legacy = live();
    expect(staleDirLock(legacy)).toBe(false);
    // another host's owner of another boot cannot be judged by boot: it is checked by whether it still holds the lock
    const elsewhere = live({ host: `not-${os.hostname()}`, bootId: otherBoot() });
    expect(dirLockOwnerEnded(elsewhere, elsewhere)).toBe(false);
    expect(dirLockOwnerEnded(elsewhere, undefined)).toBe(true);
  });

  it('takes over a lock left by this host in an earlier boot, and records boot and role in its own lock', async () => {
    const lock = await onKernelBootHost();
    const dir = tmp();
    fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(live({ bootId: 'b0123456789abcdef' })));
    const owner = await lock.withDirLock(dir, async () => JSON.parse(fs.readFileSync(path.join(dir, DIR_LOCK_FILE), 'utf8')) as DirLockOwner, { maxWaitMs: 2_000, role: 'queue' });
    expect(owner).toMatchObject({ pid: process.pid, bootId: lock.bootId(), role: 'queue' });
    expect(owner.bootId).toMatch(/^b[0-9a-f]{16}$/);
    expect(fs.existsSync(path.join(dir, DIR_LOCK_FILE))).toBe(false);
  });

  it('never takes a live holder for one of an earlier boot when only the boot time differs (no kernel boot id, a clock step)', async () => {
    // a machine without /proc/sys/kernel/random/boot_id: the boot id is the boot time, now minus the uptime. The uptime
    // does not follow the wall clock, so a clock step after the holder took its lock gives the boot time this process
    // computes another value than the one in the holder's lock; two boot times are never called different (bootsDiffer)
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
      if (file === '/proc/sys/kernel/random/boot_id') throw Object.assign(new Error('no boot_id here'), { code: 'ENOENT' });
      return readFileSync(file, opts as BufferEncoding);
    }) as typeof fs.readFileSync);
    vi.resetModules();
    const lock = await import('../src/pipeline/dir-lock.js');
    const here = lock.bootId();
    expect(here).toMatch(/^t\d+$/);
    const holder = live({ bootId: `t${Number(here.slice(1)) - 11}` });
    expect(lock.bootsDiffer(holder.bootId, here)).toBe(false);
    expect(lock.staleDirLock(holder)).toBe(false);
    expect(lock.dirLockOwnerEnded(holder, holder)).toBe(false);
    const dir = tmp();
    fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(holder));
    expect(lock.tryDirLockSync(dir, () => 'ran')).toEqual({ taken: false, holder });
    expect(JSON.parse(readFileSync(path.join(dir, DIR_LOCK_FILE), 'utf8'))).toEqual(holder);
    // such a holder has ended when its pid is gone, as any holder of this host and namespace
    const gone = spawnSync(process.execPath, ['-e', '0']).pid!;
    const ended = { ...holder, pid: gone, started: undefined };
    expect(lock.staleDirLock(ended)).toBe(true);
    expect(lock.dirLockOwnerEnded(ended, ended)).toBe(true);
  });

  it('tries a lock once without waiting, and waits synchronously within a bound', () => {
    const dir = tmp();
    expect(tryDirLockSync(dir, () => 'ran')).toEqual({ taken: true, value: 'ran' });
    const holder = live({ bootId: bootId() });
    fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(holder));
    const r = tryDirLockSync(dir, () => 'ran');
    expect(r).toMatchObject({ taken: false, holder: { token: holder.token } });
    const t0 = Date.now();
    expect(() => withDirLockSync(dir, () => 'ran', { maxWaitMs: 100, pollMs: 20 })).toThrow(`locked by pid ${holder.pid}`);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
});

// Where there is no /proc/sys/kernel/random/boot_id (macOS, Windows, the BSDs; Linux without procfs) bootId is `t` and
// the boot time read off the wall clock (now minus os.uptime(), which a step of the clock does not move), so a step of
// the clock (NTP, a manual change, a resumed virtual machine) moves it as a reboot would. It never proves another boot.
describe('lock owners on a host without boot_id, across a step of the wall clock', () => {
  const BOOT_ID = '/proc/sys/kernel/random/boot_id';
  const STEP_MS = 3_600_000; // the clock steps one hour forward; the machine does not reboot
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });
  /** the lock module (and production.ts, which uses it) as a process of this host without boot_id loads it now */
  const load = async () => {
    vi.resetModules();
    return { lock: await import('../src/pipeline/dir-lock.js'), production: await import('../src/pipeline/production.js') };
  };
  const withoutBootId = () => {
    const read = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, opts?: unknown) => {
      if (file === BOOT_ID) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${BOOT_ID}'`), { code: 'ENOENT' });
      return read(file, opts as never);
    }) as typeof fs.readFileSync);
  };
  const stepClock = () => {
    const now = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + STEP_MS);
  };

  it('never takes a live holder, run or record writer for one of another boot after the clock steps', async () => {
    withoutBootId();
    const holderBoot = (await load()).lock.bootId();
    expect(holderBoot).toMatch(/^t\d+$/);
    const dir = tmp();
    const holder = live({ bootId: holderBoot });
    fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(holder));
    const temp = `.production.json.${holder.pid}-${holderBoot}-0a0b0c0d.fae-tmp`; // a live writer's atomic write
    fs.writeFileSync(path.join(dir, temp), 'x');
    stepClock();
    const { lock, production } = await load();
    expect(Number(lock.bootId().slice(1)) - Number(holderBoot.slice(1))).toBeGreaterThanOrEqual(STEP_MS / 1000 - 2); // moved with the clock
    expect(lock.staleDirLock(holder)).toBe(false);
    expect(lock.staleDirLock({ ...holder, pid: 2 ** 22 + 12345 })).toBe(true); // one whose pid is gone has ended
    expect(lock.dirLockOwnerEnded(holder, holder)).toBe(false); // its run is not marked interrupted
    expect(lock.tryDirLockSync(dir, () => 'ran')).toMatchObject({ taken: false, holder: { token: holder.token } });
    expect(production.sweepRecordTemps(path.join(dir, 'production.json'))).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual([DIR_LOCK_FILE, temp].sort());
  });

  it('never takes over a lock a run of this process holds when the clock steps during the run', async () => {
    withoutBootId();
    const before = await load();
    const dir = tmp();
    const seen = await before.lock.withDirLock(dir, async (owner) => {
      stepClock();
      const { lock } = await load(); // another run, started after the step
      return { owner, other: lock.tryDirLockSync(dir, () => 'ran') };
    });
    expect(seen.owner.bootId).toMatch(/^t\d+$/);
    expect(seen.other).toMatchObject({ taken: false, holder: { token: seen.owner.token } });
  });
});
