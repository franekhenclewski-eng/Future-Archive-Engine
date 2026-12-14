// Lock owners across machine boots (src/pipeline/dir-lock.ts bootId): every cloud container has the host name `vm`, the
// same PID namespace and boots the same way, so a lock or a `running` run record from the previous container can match
// a live pid and start time here. An owner of this host name whose boot differs from this machine's has ended.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BOOT_TIME_TOLERANCE_S,
  DIR_LOCK_FILE,
  bootId,
  bootsDiffer,
  dirLockOwnerEnded,
  processStart,
  staleDirLock,
  tryDirLockSync,
  withDirLock,
  withDirLockSync,
  type DirLockOwner,
} from '../src/pipeline/dir-lock.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-dir-lock-boot-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const PID_NS = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
/** the parent process (running), as an owner of this host and namespace */
const live = (o: Partial<DirLockOwner> = {}): DirLockOwner => {
  const started = processStart(process.ppid);
  return { pid: process.ppid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}), ...o };
};
const otherBoot = () => (bootId().startsWith('b') ? 'b0123456789abcdef' : `t${Number(bootId().slice(1)) - 3600}`);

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

  it('compares boot times within the tolerance, and never calls an unknown boot different', () => {
    expect(bootsDiffer('t1000', `t${1000 + BOOT_TIME_TOLERANCE_S}`)).toBe(false);
    expect(bootsDiffer('t1000', `t${1001 + BOOT_TIME_TOLERANCE_S}`)).toBe(true);
    expect(bootsDiffer('b01', 'b01')).toBe(false);
    expect(bootsDiffer('b01', 'b02')).toBe(true);
    expect(bootsDiffer(undefined, 'b02')).toBe(false);
    expect(bootsDiffer('b01', 't1000')).toBe(false); // kinds differ: not comparable
  });

  it('counts an owner of this host name from another boot as ended, even with a live pid and start time', () => {
    const fromBefore = live({ bootId: otherBoot() });
    expect(staleDirLock(fromBefore)).toBe(true);
    expect(dirLockOwnerEnded(fromBefore, fromBefore)).toBe(true); // even while it still "holds" the lock
    // another PID namespace too: the boot decides first
    expect(dirLockOwnerEnded({ ...fromBefore, pidNs: 'pid:[1]' }, fromBefore)).toBe(true);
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
    const dir = tmp();
    fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(live({ bootId: otherBoot() })));
    const owner = await withDirLock(dir, async () => JSON.parse(fs.readFileSync(path.join(dir, DIR_LOCK_FILE), 'utf8')) as DirLockOwner, { maxWaitMs: 2_000, role: 'queue' });
    expect(owner).toMatchObject({ pid: process.pid, bootId: bootId(), role: 'queue' });
    expect(fs.existsSync(path.join(dir, DIR_LOCK_FILE))).toBe(false);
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
