// `fae preflight` and the `fae estimate` lines through the real CLI (child processes, about 2 s each): a project id
// that is a path is refused before anything is read or made, `--device gpu` without `=` is refused (it once estimated
// for the CPU without a word), the disk line never says 0 MB for an unknown size, and `fae preflight` reads only. The
// options `fae preflight` takes are checked in-process.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { preflightOptions } from '../src/cli/commands/preflight.js';

const REPO = path.join(import.meta.dirname, '..');
// FAE_OUTPUT_DIR is ROOT/output: an id like "../escape" would land in ROOT/escape
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-preflight-cli-'));
const OUTPUT = path.join(ROOT, 'output');
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const fae = (...argv: string[]) =>
  spawnSync(path.join(REPO, 'node_modules', '.bin', 'tsx'), [path.join(REPO, 'src', 'cli', 'main.ts'), ...argv], {
    encoding: 'utf8',
    cwd: REPO,
    env: { ...process.env, NODE_NO_WARNINGS: '1', FAE_OUTPUT_DIR: OUTPUT, FAE_PROJECTS_DIR: '', FAE_OFFLINE: '1' },
  });

describe('fae estimate', () => {
  it('refuses a project id that is a path', () => {
    const r = fae('estimate', '../testbeds/testbed-hybrid-control', '--quality', 'draft');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Invalid project id "../testbeds/testbed-hybrid-control"');
    expect(r.stdout).toBe('');
  }, 120_000);

  it('refuses --device without "=" instead of estimating for the CPU', () => {
    const r = fae('estimate', 'archive-001-the-last-signal', '--device', 'gpu', '--quality', 'draft');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--device takes a value: --device=cpu or --device=gpu');
    const bad = fae('estimate', 'archive-001-the-last-signal', '--device=tpu');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('--device takes cpu or gpu, not "tpu"');
  }, 120_000);

  it('estimates for the device asked, with a disk line that is a figure with its basis or a bound, never 0 MB', () => {
    const r = fae('estimate', 'archive-001-the-last-signal', '--device=gpu', '--quality', 'preview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('archive-001-the-last-signal — preview, gpu (');
    const disk = r.stdout.split('\n').find((l) => l.startsWith('disk (shot MP4s + Cycles frames): '))!;
    expect(disk).toMatch(/: (\d+ MB \((measured|benchmark)\)|unknown \(bound [1-9]\d* MB\): no size measured for )/);
    expect(disk).not.toMatch(/(^|\D)0 MB/);
  }, 120_000);
});

describe('fae preflight', () => {
  it('refuses a project id that is a path, and makes nothing', () => {
    const r = fae('preflight', '../escape');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"../escape" is not a project id: it is a path');
    expect(fs.readdirSync(ROOT)).toEqual([]);
  }, 120_000);

  it('prints the report as JSON, exits 1 exactly when it blocks, and leaves nothing behind', () => {
    const r = fae('preflight', 'testbed-hybrid-control', '--quality', 'draft', '--stop-after', 'validate', '--json');
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({ schema: 'fae.preflight/1', project: 'testbed-hybrid-control', quality: 'draft', stopsAfter: 'validate' });
    expect(r.status).toBe(report.blocking ? 1 : 0);
    // nothing after validation is needed: no narration, no Chromium, no render
    for (const id of ['tools.chromium', 'renderer.backends', 'audio.narration', 'memory.worker']) expect(report.checks.find((c: { id: string }) => c.id === id).severity).toBe('info');
    expect(report.checks.find((c: { id: string }) => c.id === 'output.writable').severity).toBe('info');
    // it reads only: the output probe removed its file and the directories it made for it
    expect(fs.readdirSync(ROOT)).toEqual([]);
    // a blocking report on any machine (a narration provider no tier allows): exit 1, every error and its remedy
    const blocked = fae('preflight', 'testbed-hybrid-control', '--quality', 'draft', '--stop-after', 'preflight', '--narration', 'elevenlabs');
    expect(blocked.status, blocked.stderr).toBe(1);
    expect(blocked.stdout).toContain('ERROR policy.script: narration provider "elevenlabs" is not allowed for draft runs');
    expect(blocked.stdout).toContain('remedy: use a narration provider the series allows');
    expect(blocked.stdout).toMatch(/BLOCKED: the run would stop in its preflight stage/);
    expect(fs.readdirSync(ROOT)).toEqual([]);
  }, 120_000);

  it('takes the options of the run it checks, and refuses what that run would refuse', () => {
    const opts = (...argv: string[]) => preflightOptions(parseArgs(['preflight', 'x', ...argv]), 'x');
    expect(opts('--quality', 'draft')).toMatchObject({ quality: 'draft', projectId: 'x', stopAfter: undefined, only: undefined });
    // --shot checks `render --shot`: it stops after the render stage
    expect(opts('--shot', 'S01,S02')).toMatchObject({ quality: 'final', stopAfter: 'render', only: ['S01', 'S02'] });
    expect(opts('--shot', 'S01', '--stop-after', 'render')).toMatchObject({ stopAfter: 'render' });
    expect(() => opts('--shot', 'S01', '--stop-after', 'validate')).toThrow('leave out --stop-after');
    expect(() => opts('--stop-after', 'mastering')).toThrow('--stop-after takes a stage (validate, script-approval, preflight');
    expect(() => opts('--workers', '0')).toThrow('--workers takes a positive whole number, not "0"');
    expect(() => opts('--quality', 'ultra')).toThrow('unknown quality "ultra"');
    expect(() => opts('--audio', 'stereo')).toThrow('--audio takes mix or none');
    expect(opts('--workers', '3', '--narration', 'flite', '--frames', 'none', '--audio', 'mix')).toMatchObject({ workers: 3, narration: 'flite', frames: 'none', audio: 'mix' });
  });
});
