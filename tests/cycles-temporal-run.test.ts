// The Cycles temporal benchmark (src/cli/cycles-temporal.ts) gives each run a directory of its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as tool from '../src/cli/cycles-temporal.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('cycles-temporal run directory', () => {
  // Regression (Graphify review of pull request 1): the run id counts seconds and the directory was made with
  // `recursive`, so a run started in the same second as another wrote the same scene, frame and report files.
  it('creates the directory of a run and refuses a run id whose directory exists', () => {
    const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-temporal-run-')), '_bench', 'temporal');
    dirs.push(path.dirname(path.dirname(root)));
    const out = tool.newRunDir(root, '20261218-040000');
    expect(out).toBe(path.join(root, '20261218-040000'));
    expect(fs.statSync(out).isDirectory()).toBe(true);
    fs.writeFileSync(path.join(out, 'report.json'), '{"run":1}');
    expect(() => tool.newRunDir(root, '20261218-040000')).toThrow(/exists: another run started in the same second/);
    expect(fs.readFileSync(path.join(out, 'report.json'), 'utf8')).toBe('{"run":1}');
    expect(tool.newRunDir(root, '20261218-040001')).toBe(path.join(root, '20261218-040001'));
  });
});
