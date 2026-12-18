// Atomic writes (src/core/atomic-write.ts): a reader sees the old file or the new one, a failed write leaves the old
// file and no temporary file, and the temporary names are the git-ignored `.<name>.<tag>.fae-tmp`.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempOwner, tempPath, writeFileAtomic, writeJsonAtomic } from '../src/core/atomic-write.js';

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-atomic-'))));
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('atomic writes', () => {
  it('replaces a file whole and leaves no temporary file', () => {
    const f = path.join(dir, 'production.json');
    fs.writeFileSync(f, 'old');
    writeFileAtomic(f, 'new content');
    expect(fs.readFileSync(f, 'utf8')).toBe('new content');
    writeFileAtomic(f, Buffer.from([1, 2, 3]), { fsync: true });
    expect([...fs.readFileSync(f)]).toEqual([1, 2, 3]);
    expect(fs.readdirSync(dir)).toEqual(['production.json']);
  });

  it('serialises JSON exactly as the committed records always were (two spaces, final newline)', () => {
    const f = path.join(dir, 'r.json');
    const value = { project: 'x', approvals: {}, history: [{ runId: 'a', stages: { validate: { status: 'done' } } }] };
    writeJsonAtomic(f, value);
    expect(fs.readFileSync(f, 'utf8')).toBe(JSON.stringify(value, null, 2) + '\n');
  });

  it('keeps the old file whole and removes its temporary file when the write fails half-way (disk full)', () => {
    const f = path.join(dir, 'state.json');
    fs.writeFileSync(f, 'old content');
    // the write puts half of the data down, then fails: a writer that wrote the target in place would leave it torn
    const real = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((target, data) => {
      const buf = Buffer.from(data as string);
      real(target as string | number, buf.subarray(0, buf.length >> 1));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    expect(() => writeFileAtomic(f, 'new content, longer than the old one')).toThrow(/ENOSPC/);
    vi.restoreAllMocks();
    expect(fs.readFileSync(f, 'utf8')).toBe('old content');
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
  });

  it('removes its temporary file when the rename fails, and leaves the target alone', () => {
    // the target is a non-empty directory: the rename fails after the temporary file was written
    const target = path.join(dir, 'a-directory');
    fs.mkdirSync(path.join(target, 'inside'), { recursive: true });
    expect(() => writeFileAtomic(target, 'x')).toThrow();
    expect(fs.existsSync(path.join(target, 'inside'))).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(['a-directory']);
  });

  it("never removes another write's temporary file when the same tag is taken, so that write still lands", () => {
    // automated review of pull request 7: a second write with the same explicit tag failed its exclusive create and
    // then removed the first write's temporary file, whose rename failed and whose update was lost
    const f = path.join(dir, 'production.json');
    fs.writeFileSync(f, 'old');
    const tag = '123-b0123-abcd';
    const first = tempPath(f, tag); // a first write with this tag: its temporary file is written, not renamed yet
    fs.writeFileSync(first, 'first write', { flag: 'wx' });
    expect(() => writeFileAtomic(f, 'second write', { tag })).toThrow(/EEXIST/);
    expect(fs.readFileSync(first, 'utf8')).toBe('first write');
    fs.renameSync(first, f); // the first write's rename
    expect(fs.readFileSync(f, 'utf8')).toBe('first write');
    expect(fs.readdirSync(dir)).toEqual(['production.json']);
  });

  it('names temporary files `.<name>.<tag>.fae-tmp`, git-ignored, with the writer readable back', () => {
    const t = tempPath(path.join(dir, 'production.json'), '123-b0123-abcd');
    expect(path.basename(t)).toBe('.production.json.123-b0123-abcd.fae-tmp');
    expect(tempOwner(path.basename(t), 'production.json')).toBe('123-b0123-abcd');
    expect(tempOwner('.catalogue.json.1-x.fae-tmp', 'production.json')).toBeUndefined();
    expect(tempOwner('production.json', 'production.json')).toBeUndefined();
    expect(() => tempPath(path.join(dir, 'x'), '../escape')).toThrow(/letters, digits/);
    const ignored = spawnSync('git', ['check-ignore', '-q', 'projects/archive-001-the-last-signal/.production.json.1-b2-c3.fae-tmp'], { cwd: path.join(import.meta.dirname, '..') });
    expect(ignored.status).toBe(0);
  });

  it('never lets a reader in another process see a part of the file while it is replaced', async () => {
    const f = path.join(dir, 'big.json');
    const stop = path.join(dir, 'stop');
    const n = 1 << 20;
    const a = 'a'.repeat(n);
    const b = 'b'.repeat(n);
    writeFileAtomic(f, a);
    // a plain node reader reads the file in a loop until told to stop and counts the reads that were not one whole file
    const reader = `
      const fs = require('node:fs');
      const [f, stop, n] = process.argv.slice(1);
      let reads = 0, torn = 0;
      process.stdout.write('ready\\n');
      while (!fs.existsSync(stop)) {
        const s = fs.readFileSync(f, 'utf8');
        reads++;
        if (s.length !== Number(n) || s[0] !== s[s.length - 1]) torn++;
      }
      process.stdout.write(JSON.stringify({ reads, torn }) + '\\n');`;
    const child = spawn(process.execPath, ['-e', reader, f, stop, String(n)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    await new Promise<void>((resolve) => {
      const wait = () => (out.includes('ready') ? resolve() : setTimeout(wait, 5));
      wait();
    });
    for (let i = 0; i < 200; i++) writeFileAtomic(f, i % 2 ? a : b);
    fs.writeFileSync(stop, '');
    await new Promise((resolve) => child.on('close', resolve));
    const { reads, torn } = JSON.parse(out.trim().split('\n').pop()!) as { reads: number; torn: number };
    expect(reads).toBeGreaterThan(0);
    expect(torn).toBe(0);
  }, 20_000);
});
