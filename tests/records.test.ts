// Record writes (src/pipeline/production.ts updateRecords): every write of production.json (and of the catalogue) takes
// the record lock, re-reads, mutates synchronously and writes atomically, so concurrent writers never lose an update;
// the serialisation is byte-identical to the committed records; film hashes are read in chunks.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIR_LOCK_FILE, DirLockTimeoutError, bootId, processStart, type DirLockOwner } from '../src/pipeline/dir-lock.js';
import { addReview, approve, fileSha256, loadRecord, recordFile, recordLockDir, saveRecord, serialiseRecord, updateRecord, updateRecords, type HistoryEntry } from '../src/pipeline/production.js';
import { catalogueFile, readCatalogue } from '../src/pipeline/catalogue.js';

const REPO = path.join(import.meta.dirname, '..');
const ID = 'testbed-records';
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-records-test-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'output'));
  fs.mkdirSync(path.join(root, 'projects', ID), { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const PID_NS = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : undefined;
/** a live holder of a lock: the parent process */
const liveOwner = (): DirLockOwner => {
  const started = processStart(process.ppid);
  return { pid: process.ppid, host: os.hostname(), token: crypto.randomUUID(), since: 'test', ...(PID_NS ? { pidNs: PID_NS } : {}), ...(started ? { started } : {}) };
};
const holdRecordLock = (id = ID) => {
  const dir = recordLockDir(id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); // as the writer makes it: a looser base is refused
  const file = path.join(dir, DIR_LOCK_FILE);
  const o = liveOwner();
  fs.writeFileSync(file, JSON.stringify(o));
  return { file, owner: o, release: () => fs.rmSync(file, { force: true }) };
};
const entry = (runId: string): HistoryEntry => ({ runId, startedAt: runId, status: 'running', quality: 'draft', stages: {} });

describe('the record lock directory', () => {
  // The lock directory has a fixed name in the production's directory, which others may be able to write: another user
  // could make it first, or put a link there, and so hold every record lock of this user or have lock files written
  // where the link points.
  it.skipIf(process.getuid === undefined)('refuses a lock directory that is a link, writable by others or owned by another user', async () => {
    const base = path.join(fs.realpathSync(path.join(root, 'projects', ID)), `.fae-record-lock-${process.getuid!()}`);
    expect(recordLockDir(ID)).toBe(base);
    const write = (runId: string) => updateRecord(ID, (r) => void r.history.push(entry(runId)));
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, base);
    await expect(write('a')).rejects.toThrow(/not a private directory/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(fs.existsSync(recordFile(ID))).toBe(false);
    fs.rmSync(base);
    fs.mkdirSync(base);
    fs.chmodSync(base, 0o777);
    await expect(write('a')).rejects.toThrow(/not a private directory/);
    if (process.getuid!() === 0) {
      fs.chmodSync(base, 0o700);
      fs.chownSync(base, 4242, 4242);
      await expect(write('a')).rejects.toThrow(/not a private directory/);
      fs.chownSync(base, 0, 0);
    }
    expect(fs.existsSync(recordFile(ID))).toBe(false);
    fs.chmodSync(base, 0o700);
    await write('b');
    expect(loadRecord(ID).history.map((h) => h.runId)).toEqual(['b']);
  });
});

describe('record writes', () => {
  it('keeps every one of many concurrent updates (no lost update)', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => updateRecord(ID, (r) => void r.history.push(entry(`run-${i}`)))));
    expect(
      loadRecord(ID)
        .history.map((h) => h.runId)
        .sort(),
    ).toEqual(Array.from({ length: 25 }, (_, i) => `run-${i}`).sort());
  });

  it('keeps the updates of two processes writing the same record at the same time', async () => {
    const script = path.join(root, 'writer.mts');
    const prod = pathToFileURL(path.join(REPO, 'src', 'pipeline', 'production.ts')).href;
    const N = 40;
    fs.writeFileSync(
      script,
      [
        `import { updateRecord } from ${JSON.stringify(prod)};`,
        `const go = new Promise((r) => process.stdin.once('data', r));`,
        `console.log('ready');`,
        `await go;`,
        `for (let i = 0; i < ${N}; i++) { await updateRecord(${JSON.stringify(ID)}, (r) => void r.history.push({ runId: 'child-' + i, startedAt: '', status: 'running', quality: 'draft', stages: {} })); await new Promise((r) => setTimeout(r, 2)); }`,
        `process.exit(0);`,
      ].join('\n'),
    );
    const child = spawn(path.join(REPO, 'node_modules', '.bin', 'tsx'), [script], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const done = new Promise<number | null>((resolve) => child.on('exit', resolve));
    await new Promise<void>((resolve) => child.stdout.on('data', (d: Buffer) => d.toString().includes('ready') && resolve()));
    child.stdin.write('go\n');
    // both write at once: the parent writes until the child has written all its updates
    let childDone = false;
    void done.then(() => (childDone = true));
    let written = 0;
    while (!childDone) {
      await updateRecord(ID, (r) => void r.history.push(entry(`parent-${written}`)));
      written++;
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(await done).toBe(0);
    const ids = loadRecord(ID).history.map((h) => h.runId);
    expect(ids.filter((x) => x.startsWith('parent-'))).toHaveLength(written);
    expect(ids.filter((x) => x.startsWith('child-'))).toHaveLength(N);
    // they did overlap: some child update landed between two of the parent's
    const firstChild = ids.findIndex((x) => x.startsWith('child-'));
    const lastParent = ids.map((x) => x.startsWith('parent-')).lastIndexOf(true);
    expect(firstChild).toBeLessThan(lastParent);
  }, 30_000);

  it('waits for another holder of the record lock, and fails naming it when it holds on past the bound', async () => {
    const held = holdRecordLock();
    const err = await updateRecord(ID, () => undefined, { maxWaitMs: 150 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DirLockTimeoutError);
    expect((err as Error).message).toContain(`pid ${held.owner.pid} on ${held.owner.host}`);
    setTimeout(held.release, 100);
    const t0 = Date.now();
    await updateRecord(ID, (r) => void r.history.push(entry('after')));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
    expect(loadRecord(ID).history.map((h) => h.runId)).toEqual(['after']);
  });

  it('releases the lock when the mutation throws, and writes nothing', async () => {
    await updateRecord(ID, (r) => void r.history.push(entry('a')));
    const before = fs.readFileSync(recordFile(ID), 'utf8');
    await expect(
      updateRecord(ID, (r) => {
        r.history.push(entry('half'));
        throw new Error('mutation failed');
      }),
    ).rejects.toThrow('mutation failed');
    expect(fs.readFileSync(recordFile(ID), 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(recordLockDir(ID), DIR_LOCK_FILE))).toBe(false);
    const t0 = Date.now();
    await updateRecord(ID, (r) => void r.history.push(entry('b')));
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(loadRecord(ID).history.map((h) => h.runId)).toEqual(['a', 'b']);
  });

  it('refuses an asynchronous mutation (the lock is never held across an await)', async () => {
    await expect(updateRecords(ID, async () => undefined)).rejects.toThrow(/must be synchronous/);
    expect(fs.existsSync(recordFile(ID))).toBe(false);
  });

  it('writes nothing when nothing changed: no file made, no file touched', async () => {
    await updateRecord(ID, () => undefined);
    expect(fs.existsSync(recordFile(ID))).toBe(false);
    await updateRecord(ID, (r) => void r.history.push(entry('a')));
    const ino = fs.statSync(recordFile(ID)).ino;
    await updateRecords(ID, () => undefined);
    expect(fs.statSync(recordFile(ID)).ino).toBe(ino); // an atomic write would have replaced the inode
    expect(fs.existsSync(catalogueFile(ID))).toBe(false);
  });

  it('keeps the lock beside the record, where the record really is, and out of the repository', () => {
    const dir = recordLockDir(ID);
    expect(path.dirname(dir)).toBe(fs.realpathSync(path.dirname(recordFile(ID))));
    expect(path.basename(dir)).toMatch(/^\.fae-record-lock-(\d+|user)$/);
    // the same record through a symlinked tree: the same lock
    fs.symlinkSync(path.join(root, 'projects'), path.join(root, 'linked'));
    vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'linked'));
    expect(recordLockDir(ID)).toBe(dir);
    // whatever the output directory, and whatever the temporary directory of the process
    vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'elsewhere'));
    expect(recordLockDir(ID)).toBe(dir);
    for (const v of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(v, path.join(root, 'another-tmp'));
    expect(recordLockDir(ID)).toBe(dir);
    // never committed: the lock, the files written aside and the break markers beside it are git-ignored
    for (const f of [
      'projects/archive-001-the-last-signal/.fae-record-lock-0/.run.lock',
      'testbeds/testbed-temporal-reference/.fae-record-lock-1000/.run.lock.break-x',
      'projects/x/.fae-record-lock-user/',
    ])
      expect(spawnSync('git', ['check-ignore', '-q', '--no-index', f], { cwd: REPO }).status, f).toBe(0);
  });

  // Regression (internal review of the run lifecycle): the lock was under os.tmpdir(), which follows TMPDIR. Two writers
  // of one record with different temporary directories (a terminal and a cron job, a sandboxed shell, a unit with a
  // private /tmp) took different locks, and the one that had read the record first wrote the other's update away.
  it('keeps the updates of two processes whose temporary directories differ', async () => {
    const script = path.join(root, 'slow-writer.mts');
    const prod = pathToFileURL(path.join(REPO, 'src', 'pipeline', 'production.ts')).href;
    const HOLD_MS = 700;
    fs.writeFileSync(
      script,
      [
        `import { updateRecord } from ${JSON.stringify(prod)};`,
        // it has read the record and holds its mutation open, as a slow writer would
        `await updateRecord(${JSON.stringify(ID)}, (r) => { r.history.push({ runId: 'slow', startedAt: '', status: 'running', quality: 'draft', stages: {} }); console.log('read'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${HOLD_MS}); });`,
        `process.exit(0);`,
      ].join('\n'),
    );
    for (const t of ['t1', 't2']) fs.mkdirSync(path.join(root, t));
    const child = spawn(path.join(REPO, 'node_modules', '.bin', 'tsx'), [script], { env: { ...process.env, TMPDIR: path.join(root, 't1') }, stdio: ['ignore', 'pipe', 'inherit'] });
    const done = new Promise<number | null>((resolve) => child.on('exit', resolve));
    await new Promise<void>((resolve) => child.stdout.on('data', (d: Buffer) => d.toString().includes('read') && resolve()));
    vi.stubEnv('TMPDIR', path.join(root, 't2'));
    const t0 = Date.now();
    await updateRecord(ID, (r) => void r.history.push(entry('fast')));
    const waited = Date.now() - t0;
    expect(await done).toBe(0);
    expect(loadRecord(ID).history.map((h) => h.runId)).toEqual(['slow', 'fast']);
    expect(waited).toBeGreaterThanOrEqual(HOLD_MS / 2); // it waited for the slow writer
    // nothing of the lock is in either temporary directory
    expect([...fs.readdirSync(path.join(root, 't1')), ...fs.readdirSync(path.join(root, 't2'))].filter((f) => f.startsWith('fae-'))).toEqual([]);
  }, 30_000);

  it('records approvals and reviews under the lock (they wait for a holder)', async () => {
    const held = holdRecordLock();
    setTimeout(held.release, 120);
    const t0 = Date.now();
    await approve(ID, 'script', 'abc', 'operator', 'ok');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
    await addReview(ID, { hash: 'f'.repeat(64), file: 'output/x.mp4', state: 'accepted', by: 'operator', at: 'now' });
    const rec = loadRecord(ID);
    expect(rec.approvals.script).toMatchObject({ hash: 'abc', by: 'operator', note: 'ok' });
    expect(rec.reviews).toEqual([{ hash: 'f'.repeat(64), file: 'output/x.mp4', state: 'accepted', by: 'operator', at: 'now' }]);
  });

  it('writes the catalogue first, then the record; a protected production keeps its catalogue in output/', async () => {
    const renamed: string[] = [];
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      renamed.push(path.basename(String(b)));
      return rename(a, b);
    });
    await updateRecords(ID, (r, c) => {
      r.history.push(entry('r1'));
      c.nextVersion = 2;
    });
    expect(renamed).toEqual(['catalogue.json', 'production.json']);
    expect(catalogueFile(ID)).toBe(path.join(root, 'projects', ID, 'catalogue.json'));
    expect(readCatalogue(ID)).toEqual({ schema: 'fae.catalogue/1', project: ID, nextVersion: 2, entries: [] });

    const archive = 'archive-001-the-last-signal';
    fs.mkdirSync(path.join(root, 'projects', archive), { recursive: true });
    await updateRecords(archive, (_r, c) => void (c.nextVersion = 5));
    expect(catalogueFile(archive)).toBe(path.join(root, 'output', archive, 'catalogue.local.json'));
    expect(readCatalogue(archive)?.nextVersion).toBe(5);
    // no new tracked file in a protected directory: only its record lock's directory (git-ignored), empty after the write
    expect(fs.readdirSync(path.join(root, 'projects', archive))).toEqual([path.basename(recordLockDir(archive))]);
    expect(fs.readdirSync(recordLockDir(archive))).toEqual([]);
  });

  it('reads no catalogue when there is none, and refuses one of another schema or another project', () => {
    expect(readCatalogue(ID)).toBeUndefined();
    const f = catalogueFile(ID);
    fs.writeFileSync(f, JSON.stringify({ schema: 'fae.catalogue/0', project: ID, nextVersion: 1, entries: [] }));
    expect(() => readCatalogue(ID)).toThrow(/not a catalogue of schema fae\.catalogue\/1/);
    fs.writeFileSync(f, JSON.stringify({ schema: 'fae.catalogue/1', project: 'testbed-other', nextVersion: 1, entries: [] }));
    expect(() => readCatalogue(ID)).toThrow(/the catalogue of "testbed-other", not of testbed-records/);
    fs.writeFileSync(f, JSON.stringify({ schema: 'fae.catalogue/1', project: ID, entries: [] }));
    expect(() => readCatalogue(ID)).toThrow(/entries or nextVersion missing/);
  });

  // Graphify review of pull request 7 (81dd6bd, S11-3): an empty or truncated catalogue threw JSON.parse's bare
  // SyntaxError (and `null` a TypeError), naming no file, from readCatalogue and from every record update.
  it('refuses an empty, truncated or null catalogue, naming the file', async () => {
    const f = catalogueFile(ID);
    const named = new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: not a catalogue`);
    for (const text of ['', '{"schema":"fae.catalogue/1","project":"testbed-records","nextVer', 'null']) {
      fs.writeFileSync(f, text);
      expect(() => readCatalogue(ID), JSON.stringify(text)).toThrow(named);
      await expect(
        updateRecords(ID, () => {}),
        JSON.stringify(text),
      ).rejects.toThrow(named);
      expect(fs.readFileSync(f, 'utf8')).toBe(text); // left as it was
    }
  });

  it('removes the temporary files of writers that ended, never those of a live one', async () => {
    const dir = path.join(root, 'projects', ID);
    const mine = bootId();
    const deadPid = 2 ** 22 + 12345; // above any pid this machine hands out
    const dead = `.production.json.${deadPid}-${mine}-0a0b0c0d.fae-tmp`;
    const live = `.production.json.${process.ppid}-${mine}-0a0b0c0d.fae-tmp`;
    const otherBootOld = `.production.json.42-b0000000000000000-0a0b0c0d.fae-tmp`;
    const otherBootNew = `.production.json.43-b0000000000000000-0a0b0c0d.fae-tmp`;
    const unrelated = '.notes.json.1-b0-0a.fae-tmp';
    for (const f of [dead, live, otherBootOld, otherBootNew, unrelated]) fs.writeFileSync(path.join(dir, f), 'x');
    fs.utimesSync(path.join(dir, otherBootOld), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await updateRecord(ID, (r) => void r.history.push(entry('a')));
    expect(fs.readdirSync(dir).sort()).toEqual([live, otherBootNew, unrelated, 'production.json', path.basename(recordLockDir(ID))].sort());
  });
});

describe('record serialisation', () => {
  it('round-trips the committed archive records byte for byte (read-only, in a temporary copy)', async () => {
    const archives = fs.readdirSync(path.join(REPO, 'projects')).filter((d) => /^archive-00\d-/.test(d) && fs.existsSync(path.join(REPO, 'projects', d, 'production.json')));
    expect(archives.length).toBeGreaterThanOrEqual(3);
    for (const id of archives) {
      const original = fs.readFileSync(path.join(REPO, 'projects', id, 'production.json'));
      fs.mkdirSync(path.join(root, 'projects', id), { recursive: true });
      fs.writeFileSync(path.join(root, 'projects', id, 'production.json'), original);
      expect(Buffer.from(serialiseRecord(loadRecord(id)))).toEqual(original);
      saveRecord(loadRecord(id));
      expect(fs.readFileSync(recordFile(id))).toEqual(original);
      await updateRecord(id, () => undefined);
      expect(fs.readFileSync(recordFile(id))).toEqual(original);
    }
  });

  it('hashes files in chunks exactly as one read would (0 B, 1 B, 1 MiB + 1 B, 3 MiB + 7 B)', () => {
    for (const size of [0, 1, (1 << 20) + 1, 3 * (1 << 20) + 7]) {
      const f = path.join(root, `f${size}.bin`);
      const data = crypto.randomBytes(size);
      fs.writeFileSync(f, data);
      expect(fileSha256(f)).toBe(crypto.createHash('sha256').update(data).digest('hex'));
    }
  });
});
