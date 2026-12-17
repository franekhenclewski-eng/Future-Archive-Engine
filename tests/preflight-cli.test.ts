// `fae preflight` and the `fae estimate` lines through the real CLI (child processes): a project id that is a path is
// refused before anything is read (it once resolved outside the projects tree), `--device gpu` without `=` is refused
// (it once estimated for the CPU without a word), and the disk line never says 0 MB for an unknown size.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = path.join(import.meta.dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-preflight-cli-'));
afterAll(() => fs.rmSync(OUT, { recursive: true, force: true }));

const fae = (...argv: string[]) =>
  spawnSync(path.join(REPO, 'node_modules', '.bin', 'tsx'), [path.join(REPO, 'src', 'cli', 'main.ts'), ...argv], {
    encoding: 'utf8',
    cwd: REPO,
    env: { ...process.env, NODE_NO_WARNINGS: '1', FAE_OUTPUT_DIR: OUT, FAE_PROJECTS_DIR: '', FAE_OFFLINE: '1' },
  });

describe('fae estimate', () => {
  it('refuses a project id that is a path (it read testbeds/ through projects/../)', () => {
    const r = fae('estimate', '../testbeds/testbed-hybrid-control', '--quality', 'draft');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"../testbeds/testbed-hybrid-control" is not a project id: it is a path');
    expect(r.stdout).toBe('');
  }, 30_000);

  it('refuses --device without "=" instead of estimating for the CPU', () => {
    const r = fae('estimate', 'archive-001-the-last-signal', '--device', 'gpu', '--quality', 'draft');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--device takes a value: --device=cpu or --device=gpu');
    const bad = fae('estimate', 'archive-001-the-last-signal', '--device=tpu');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('--device takes cpu or gpu, not "tpu"');
  }, 30_000);

  it('estimates for the device asked, with a disk line that is a figure with its basis or a bound, never 0 MB', () => {
    const r = fae('estimate', 'archive-001-the-last-signal', '--device=gpu', '--quality', 'preview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('archive-001-the-last-signal — preview, gpu (');
    const disk = r.stdout.split('\n').find((l) => l.startsWith('disk (shot MP4s + Cycles frames): '))!;
    expect(disk).toMatch(/: (\d+ MB \((measured|benchmark)\)|unknown \(bound [1-9]\d* MB\): no size measured for )/);
    expect(disk).not.toMatch(/(^|\D)0 MB/);
  }, 30_000);
});

describe('fae preflight', () => {
  it('refuses a project id that is a path', () => {
    const r = fae('preflight', '../escape');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"../escape" is not a project id: it is a path');
  }, 30_000);

  it('prints the report as JSON, and exits 1 exactly when it blocks', () => {
    const r = fae('preflight', 'testbed-hybrid-control', '--quality', 'draft', '--stop-after', 'validate', '--json');
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({ schema: 'fae.preflight/1', project: 'testbed-hybrid-control', quality: 'draft', stopsAfter: 'validate' });
    expect(r.status).toBe(report.blocking ? 1 : 0);
    // nothing after validation is needed: no narration, no Chromium, no render
    for (const id of ['tools.chromium', 'renderer.backends', 'audio.narration', 'memory.worker']) expect(report.checks.find((c: { id: string }) => c.id === id).severity).toBe('info');
    // it reads only: no run directory, no probe file left behind
    expect(fs.readdirSync(path.join(OUT, 'testbed-hybrid-control'))).toEqual([]);
  }, 30_000);

  it('refuses a stage that does not exist', () => {
    const r = fae('preflight', 'testbed-hybrid-control', '--stop-after', 'mastering');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--stop-after takes a stage (validate, script-approval, preflight');
  }, 30_000);
});
