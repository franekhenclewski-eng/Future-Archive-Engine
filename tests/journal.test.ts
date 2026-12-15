// The run journal (src/pipeline/journal.ts): output/<id>/runs/<runId>/, evidence written while a run runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROGRESS_INTERVAL_MS, appendEvent, openJournal, runDir, writeProgress, writeRunFile } from '../src/pipeline/journal.js';

let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-journal-'));
  vi.stubEnv('FAE_OUTPUT_DIR', out);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(out, { recursive: true, force: true });
});

const RUN = '2026-12-14T10-00-00-000Z';

describe('run journal', () => {
  it('lives in output/<id>/runs/<runId>/ and refuses a run id that is not one directory name', () => {
    expect(runDir('testbed-x', RUN)).toBe(path.join(out, 'testbed-x', 'runs', RUN));
    for (const bad of ['..', '../x', 'a/b', '', '.hidden']) expect(() => runDir('testbed-x', bad)).toThrow(/not a run id/);
  });

  it('writes nothing until something is recorded; then files whole, events one per line', () => {
    const run = { projectId: 'testbed-x', runId: RUN, journal: openJournal('testbed-x', RUN) };
    expect(fs.existsSync(run.journal.dir)).toBe(false);
    const f = writeRunFile(run, 'preflight.json', { checks: [] });
    expect(fs.readFileSync(f, 'utf8')).toBe('{\n  "checks": []\n}\n');
    appendEvent(run, { kind: 'shot-start', shot: 'S01' });
    appendEvent(run, { kind: 'shot-end', shot: 'S01' });
    const lines = fs
      .readFileSync(path.join(run.journal.dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.kind)).toEqual(['shot-start', 'shot-end']);
    expect(lines[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(() => writeRunFile(run, '../escape.json', {})).toThrow(/not a journal file name/);
    expect(fs.readdirSync(run.journal.dir).sort()).toEqual(['events.jsonl', 'preflight.json']);
  });

  it('rewrites progress at most every 2 s, unless forced', () => {
    const run = { projectId: 'testbed-x', runId: RUN, journal: openJournal('testbed-x', RUN) };
    const t = 1_000_000;
    expect(writeProgress(run, { done: 1 }, { now: t })).toBe(true);
    expect(writeProgress(run, { done: 2 }, { now: t + PROGRESS_INTERVAL_MS - 1 })).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(run.journal.dir, 'progress.json'), 'utf8')).done).toBe(1);
    expect(writeProgress(run, { done: 3 }, { now: t + 10, force: true })).toBe(true);
    expect(writeProgress(run, { done: 4 }, { now: t + 10 + PROGRESS_INTERVAL_MS })).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(run.journal.dir, 'progress.json'), 'utf8')).done).toBe(4);
  });
});
