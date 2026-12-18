// scripts/setup.sh, run as it is with stubs for ffmpeg, npm and npx first on PATH: nothing is installed, built or
// fetched. The stubs record their calls; the Node and Chromium checks of the script run for real (they only read).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '..');
const FILTERS = ['subtitles', 'flite', 'rubberband', 'xfade', 'ebur128', 'blackdetect', 'signalstats', 'atempo'];

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-setup-script-')));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const stub = (name: string, lines: string[]) => fs.writeFileSync(path.join(dir, name), ['#!/usr/bin/env bash', ...lines].join('\n') + '\n', { mode: 0o755 });
// ffmpeg: the filters and the encoder setup.sh looks for, then $STUB_ENCODER_LINES more encoder lines. The real list
// is 13 KB; with more than a pipe holds (64 KiB) a reader that stops at the first match always breaks the pipe.
stub('ffmpeg', [
  'for a in "$@"; do case "$a" in',
  '  -filters) for f in $STUB_FILTERS; do echo " ... $f             V->V       stub filter"; done; exit 0;;',
  '  -encoders)',
  '    [ -n "${STUB_NO_LIBX264:-}" ] || echo " V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)"',
  '    if [ "${STUB_ENCODER_LINES:-0}" -gt 0 ]; then printf " V....D stub%05d            a stub encoder that pads the list\\n" $(seq 1 "$STUB_ENCODER_LINES"); fi',
  '    exit 0;;',
  '  -version) echo "ffmpeg version 6.1-stub Copyright (c) the stub"; exit 0;;',
  'esac; done',
  'exit 0',
]);
stub('npm', ['echo "npm $*" >> "$STUB_LOG"', 'if [ "$*" = "run -s build:runtime" ] && [ -n "${STUB_BUILD_FAILS:-}" ]; then echo "error during build: stub failure" >&2; exit 1; fi', 'exit 0']);
stub('npx', ['echo "npx $*" >> "$STUB_LOG"', 'exit 0']);

let runs = 0;
function setup(env: Record<string, string> = {}) {
  const log = path.join(dir, `calls-${++runs}.log`);
  fs.writeFileSync(log, '');
  const r = spawnSync('bash', [path.join(ROOT, 'scripts/setup.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, STUB_FILTERS: FILTERS.join(' '), ...env },
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

describe('scripts/setup.sh (with stubs for ffmpeg, npm and npx)', () => {
  it('finds libx264 in a long encoder list and goes on to npm ci', () => {
    const r = setup({ STUB_ENCODER_LINES: '4000' });
    expect(r.stderr).not.toMatch(/ffmpeg lacks/);
    expect(r.stdout).toMatch(/· ffmpeg ok \(6\.1-stub\)/);
    expect(r.calls).toContain('npm ci --no-audit --no-fund');
    expect(r.stdout).toMatch(/setup complete/);
    expect(r.status).toBe(0);
  });

  it('still stops when ffmpeg lacks libx264 or a filter (negative controls)', () => {
    for (const lines of ['0', '4000']) {
      const noEncoder = setup({ STUB_NO_LIBX264: '1', STUB_ENCODER_LINES: lines });
      expect(noEncoder.status).toBe(1);
      expect(noEncoder.stderr).toMatch(/^ffmpeg lacks: libx264$/m);
      expect(noEncoder.calls).toEqual([]);
    }
    const noFilter = setup({ STUB_FILTERS: FILTERS.filter((f) => f !== 'flite').join(' ') });
    expect(noFilter.status).toBe(1);
    expect(noFilter.stderr).toMatch(/^ffmpeg lacks: flite$/m);
    expect(noFilter.calls).toEqual([]);
  });

  it('stops with an error when the runtime build fails, and never prints "setup complete"', () => {
    const failed = setup({ STUB_BUILD_FAILS: '1' });
    expect(failed.calls).toContain('npm run -s build:runtime');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/runtime build failed/);
    expect(failed.stdout).not.toMatch(/setup complete/);
    expect(failed.stdout).not.toMatch(/3D runtime built/);
    // nothing after the build runs
    expect(failed.calls.at(-1)).toBe('npm run -s build:runtime');
    // and a build that works is reported, then setup goes on
    const built = setup();
    expect(built.status).toBe(0);
    expect(built.stdout).toMatch(/· 3D runtime built/);
    expect(built.stdout).toMatch(/setup complete/);
    expect(built.calls.slice(built.calls.indexOf('npm run -s build:runtime'))).toEqual(['npm run -s build:runtime', 'npm run -s fae -- models fetch']);
  });
});
