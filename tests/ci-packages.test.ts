/**
 * scripts/ci-packages.sh installs the system packages of a CI job. Its download runs in attempts with a time limit: a
 * mirror that hangs costs one attempt, not the job (CI on `main`, 2026-12-22: the step hung for its six minutes), and an
 * attempt that still brought something does not count (2026-12-28: 94 MB at 0.35 MB/s). The script is run here with
 * stand-ins for `sudo`, `apt-get` and `du`; nothing is installed.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';

const script = path.join(paths.root, 'scripts', 'ci-packages.sh');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-ci-packages-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

let run = 0;
/** Run the script with an `apt-get` whose first `bad` index updates behave as `how`, of which the first `more` still bring something; returns what it did. */
function install(args: string[], bad = 0, how: 'hang' | 'fail' = 'hang', more = 0) {
  const dir = path.join(scratch, String(run++));
  fs.mkdirSync(dir);
  const log = path.join(dir, 'calls');
  fs.writeFileSync(log, '');
  const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  write('sudo', 'exec "$@"');
  write(
    'apt-get',
    `echo "$*" >> '${log}'
if [ "$1" = update ] && [ "$(grep -c '^update' '${log}')" -le ${bad} ]; then ${how === 'hang' ? 'exec sleep 60' : 'exit 100'}; fi`,
  );
  write('du', `n=$(grep -c '^update' '${log}')\necho "$((n < ${more} ? n : ${more}))000 total"  | tr ' ' '\\t'`);
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, timeout: 50_000 });
  return { code: r.status, out: r.stdout + r.stderr, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

const INSTALL = 'install -y -q --no-install-recommends --no-download ffmpeg';
const DOWNLOAD = 'install -y -q --no-install-recommends --download-only ffmpeg';

describe('scripts/ci-packages.sh', () => {
  it('downloads, then installs once from what it downloaded', () => {
    expect(install(['ffmpeg'])).toMatchObject({ code: 0, calls: ['update -q', DOWNLOAD, INSTALL] });
  });

  it('a mirror that hangs costs one attempt', () => {
    const r = install(['--limit=1', 'ffmpeg'], 1);
    expect(r).toMatchObject({ code: 0, calls: ['update -q', 'update -q', DOWNLOAD, INSTALL] });
    expect(r.out).toContain('::warning::package download: attempt 1 of 3');
  });

  it('a mirror that always hangs, or always fails, fails the step after three attempts and installs nothing', () => {
    for (const how of ['hang', 'fail'] as const) {
      const r = install(['--limit=1', 'ffmpeg'], 9, how);
      expect(r, how).toMatchObject({ code: 1, calls: ['update -q', 'update -q', 'update -q'] });
      expect(r.out, how).toMatch(/::error::the packages could not be downloaded in \d+ s: ffmpeg/);
    }
  });

  it('an attempt that is stopped while it still downloads does not count: the next one goes on', () => {
    const slow = install(['--limit=1', 'ffmpeg'], 5, 'fail', 5);
    expect(slow).toMatchObject({ code: 0, calls: [...Array<string>(6).fill('update -q'), DOWNLOAD, INSTALL] });
    expect(slow.out).not.toContain('::warning::');
    expect(slow.out).toContain('it goes on (1 kB more)');
    const stuck = install(['--limit=1', 'ffmpeg'], 9, 'fail', 2);
    expect(stuck).toMatchObject({ code: 1, calls: Array<string>(5).fill('update -q') });
  });

  it('refuses a call without a package and an argument that is not a package name', () => {
    for (const args of [[], ['--limit=5'], ['--allow-unauthenticated'], ['ffmpeg; id'], ['--limit=0', 'ffmpeg']]) expect(install(args), args.join(' ')).toMatchObject({ code: 2, calls: [] });
  });

  it('every attempt fits into the limit of the step, and no workflow installs a system package in another way', () => {
    const dir = path.join(paths.root, '.github', 'workflows');
    let steps = 0;
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text, file).not.toMatch(/\bapt(-get)? /);
      const uses = text.match(/run: scripts\/ci-packages\.sh/g)?.length ?? 0;
      const limited = [...text.matchAll(/timeout-minutes: (\d+)\n\s+run: scripts\/ci-packages\.sh ffmpeg\n/g)];
      expect(limited.length, file).toBe(uses);
      const [limit, most] = ['limit', 'most'].map((name) => Number(new RegExp(`^${name}=(\\d+)$`, 'm').exec(fs.readFileSync(script, 'utf8'))?.[1]));
      for (const m of limited) expect(Number(m[1]) * 60, file).toBeGreaterThan(Math.max(3 * (limit + 5), most + limit + 5) + 30);
      steps += uses;
    }
    expect(steps).toBeGreaterThan(0);
  });
});
