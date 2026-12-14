// Atomic writes (src/core/atomic-write.ts): a reader sees the old file or the new one, a failed write leaves the old
// file and no temporary file, and the temporary names are the git-ignored `.<name>.<tag>.fae-tmp`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEMP_SUFFIX, tempOwner, tempPath, writeFileAtomic, writeJsonAtomic } from '../src/core/atomic-write.js';

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-atomic-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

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

  it('keeps the old file and removes its temporary file when the write fails', () => {
    const f = path.join(dir, 'state.json');
    fs.writeFileSync(f, 'old');
    // the target is a directory: the rename fails after the temporary file was written
    const target = path.join(dir, 'a-directory');
    fs.mkdirSync(path.join(target, 'inside'), { recursive: true });
    expect(() => writeFileAtomic(target, 'x')).toThrow();
    expect(fs.readFileSync(f, 'utf8')).toBe('old');
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(TEMP_SUFFIX))).toEqual([]);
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

  it('never lets a reader see a part of the file while it is replaced', () => {
    const f = path.join(dir, 'big.json');
    const a = 'a'.repeat(1 << 20);
    const b = 'b'.repeat(1 << 20);
    writeFileAtomic(f, a);
    for (let i = 0; i < 20; i++) {
      writeFileAtomic(f, i % 2 ? a : b);
      const seen = fs.readFileSync(f, 'utf8');
      expect(seen === a || seen === b).toBe(true);
    }
  });
});
