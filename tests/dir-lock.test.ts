// The directory lock shared by processes (src/pipeline/dir-lock.ts): one run at a time in a directory, a lock whose
// process has ended is taken over, a live or unknown holder is waited for, and a run removes only its own lock.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DIR_LOCK_FILE, staleDirLock, withDirLock, type DirLockOwner } from '../src/pipeline/dir-lock.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-dir-lock-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const owner = (o: Partial<DirLockOwner>): DirLockOwner => ({ pid: process.ppid, host: os.hostname(), token: 'other', since: 'test', ...o });
const lockWith = (dir: string, o: DirLockOwner) => fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), JSON.stringify(o));
/** a pid whose process has ended */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;

describe('directory lock', () => {
  it('holds the lock while the run runs and removes it afterwards, also when the run fails', async () => {
    const dir = tmp();
    const file = path.join(dir, DIR_LOCK_FILE);
    expect(
      await withDirLock(dir, async () => {
        const o = JSON.parse(fs.readFileSync(file, 'utf8')) as DirLockOwner;
        expect([o.pid, o.host]).toEqual([process.pid, os.hostname()]);
        expect(staleDirLock(o)).toBe(false);
        return 'done';
      }),
    ).toBe('done');
    expect(fs.existsSync(file)).toBe(false);
    await expect(withDirLock(dir, async () => Promise.reject(new Error('blender failed')))).rejects.toThrow('blender failed');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('waits for a live process on this host, then runs', async () => {
    const dir = tmp();
    lockWith(dir, owner({}));
    let ran = false;
    const waits: Array<DirLockOwner | undefined> = [];
    const run = withDirLock(dir, async () => (ran = true), { pollMs: 10, onWait: (h) => waits.push(h) });
    await sleep(100);
    expect(ran).toBe(false);
    expect(waits.map((h) => h?.token)).toEqual(['other']);
    fs.rmSync(path.join(dir, DIR_LOCK_FILE));
    await run;
    expect(ran).toBe(true);
  });

  it('takes over a lock whose process has ended, or one naming this process that no run here holds', async () => {
    for (const stale of [owner({ pid: deadPid() }), owner({ pid: process.pid, token: 'left-by-an-earlier-process' })]) {
      const dir = tmp();
      lockWith(dir, stale);
      expect(staleDirLock(stale)).toBe(true);
      expect(await withDirLock(dir, async () => 'ran', { pollMs: 10, maxWaitMs: 1000 })).toBe('ran');
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  });

  it('does not take over a holder on another host or an unreadable lock: it fails after the longest wait, naming the lock', async () => {
    for (const content of [JSON.stringify(owner({ pid: deadPid(), host: 'another-host' })), '{"pid":']) {
      const dir = tmp();
      fs.writeFileSync(path.join(dir, DIR_LOCK_FILE), content);
      let ran = false;
      await expect(withDirLock(dir, async () => (ran = true), { pollMs: 10, maxWaitMs: 60 })).rejects.toThrow(`remove ${path.join(dir, DIR_LOCK_FILE)}`);
      expect(ran).toBe(false);
      expect(fs.readFileSync(path.join(dir, DIR_LOCK_FILE), 'utf8')).toBe(content);
    }
  });

  it("removes only its own lock: a lock that is no longer the run's is left in place", async () => {
    const dir = tmp();
    await withDirLock(dir, async () => lockWith(dir, owner({ token: 'taken-over' })));
    expect((JSON.parse(fs.readFileSync(path.join(dir, DIR_LOCK_FILE), 'utf8')) as DirLockOwner).token).toBe('taken-over');
  });

  it('keeps runs in separate processes apart', async () => {
    const dir = tmp();
    const log = path.join(dir, 'log');
    // a run in a child process: tells when it starts waiting, then logs its start and end while it holds the lock
    const child = path.join(tmp(), 'child.mts');
    const lock = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'pipeline', 'dir-lock.ts')).href;
    fs.writeFileSync(
      child,
      [
        `import fs from 'node:fs';`,
        `import { withDirLock } from ${JSON.stringify(lock)};`,
        `const [dir, log, name] = process.argv.slice(2);`,
        `await withDirLock(dir, async () => {`,
        `  fs.appendFileSync(log, 'start ' + name + '\\n');`,
        `  await new Promise((r) => setTimeout(r, 300));`,
        `  fs.appendFileSync(log, 'end ' + name + '\\n');`,
        `}, { pollMs: 20, onWait: () => fs.appendFileSync(log, 'wait ' + name + '\\n') });`,
        '',
      ].join('\n'),
    );
    const tsx = path.join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
    const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
    // this process holds the directory until both children wait for it, so the two then race for it
    const children = await withDirLock(dir, async () => {
      const exits = ['a', 'b'].map(
        (name) =>
          new Promise<number | null>((resolve) => {
            const p = spawn(tsx, [child, dir, log, name], { stdio: 'inherit' });
            p.on('exit', resolve);
          }),
      );
      for (let i = 0; i < 300 && lines().length < 2; i++) await sleep(50);
      expect(lines().sort()).toEqual(['wait a', 'wait b']);
      return exits;
    });
    expect(await Promise.all(children)).toEqual([0, 0]);
    const runs = lines().slice(2);
    expect(runs).toHaveLength(4);
    // one child's start and end, then the other's: never two starts in a row
    expect([runs[0]!.split(' ')[0], runs[1], runs[2]!.split(' ')[0], runs[3]]).toEqual(['start', runs[0]!.replace('start', 'end'), 'start', runs[2]!.replace('start', 'end')]);
    expect(fs.existsSync(path.join(dir, DIR_LOCK_FILE))).toBe(false);
  }, 30_000);
});
