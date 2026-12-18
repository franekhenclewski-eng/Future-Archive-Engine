// The verification tooling (docs/TESTING.md): the quick test tier (tests/tiers.json, vitest.config.ts) and the pure
// logic of `npm run verify` (scripts/lib/verify-steps.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  DOCS_FAST_CHECK,
  GATES,
  GRAPHIFY_NOT_CHECKED,
  RENDER_NOT_RUN,
  STEPS,
  VITEST_ERRORS_ENV,
  VITEST_ERRORS_REPORTER,
  assessGit,
  ciVerdict,
  classifyJob,
  endGuard,
  gatedSkips,
  githubRepo,
  localVerdict,
  markdownSummary,
  nodeSatisfies,
  npmAuditStatus,
  parseArgs,
  parseWorktrees,
  redact,
  skipAudit,
  stepsForTier,
  testStepStatus,
  testTierExclude,
  tierProblems,
  vitestAudit,
  vitestRunArgs,
  vitestRunErrors,
  type CiRun,
  type GitState,
  type StepResult,
  type VitestRunErrors,
} from '../scripts/lib/verify-steps.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const tracked = () => execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const tiers = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/tiers.json'), 'utf8')) as { heavy: Record<string, string> };

describe('quick test tier (tests/tiers.json)', () => {
  it('every heavy file is a tracked tests/*.test.ts file with a reason', () => {
    expect(Object.keys(tiers.heavy).length).toBeGreaterThan(0);
    expect(tierProblems(tiers, tracked())).toEqual([]);
  });

  it('the guard catches a renamed file, a non-test path, a missing reason and a malformed file (negative controls)', () => {
    const files = ['tests/a.test.ts', 'src/x.ts'];
    expect(tierProblems({ heavy: { 'tests/a.test.ts': 'slow', 'tests/renamed.test.ts': 'slow', 'src/x.ts': 'slow', 'tests/b.test.ts': ' ' } }, [...files, 'tests/b.test.ts'])).toEqual([
      'tests/renamed.test.ts: not a tracked file (renamed or deleted? update tests/tiers.json)',
      'src/x.ts: not a tests/*.test.ts path',
      'tests/b.test.ts: needs a reason',
    ]);
    expect(tierProblems({ heavy: ['tests/a.test.ts'] }, files)).toEqual(['tests/tiers.json needs a "heavy" object (file → reason)']);
    expect(tierProblems(null, files)).toHaveLength(1);
  });

  it('only FAE_TEST_TIER=quick excludes anything; an unknown tier is an error', () => {
    expect(testTierExclude(undefined, tiers)).toEqual([]);
    expect(testTierExclude('', tiers)).toEqual([]);
    expect(testTierExclude('full', tiers)).toEqual([]);
    expect(testTierExclude('quick', tiers)).toEqual(Object.keys(tiers.heavy));
    expect(() => testTierExclude('Quick', tiers)).toThrow(/FAE_TEST_TIER/);
  });

  it('vitest lists every file in the full tier and exactly the heavy files fewer in the quick tier', () => {
    const list = (tier: string) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, FAE_TEST_TIER: tier },
      });
      return { status: r.status, files: r.stdout.split('\n').filter((l) => l.endsWith('.test.ts')) };
    };
    const full = list('full');
    const quick = list('quick');
    expect(full.status).toBe(0);
    expect(quick.status).toBe(0);
    expect(tracked().filter((f) => /^tests\/.+\.test\.ts$/.test(f) && !full.files.includes(f))).toEqual([]);
    expect(full.files.filter((f) => !quick.files.includes(f)).sort()).toEqual(Object.keys(tiers.heavy).sort());
    expect(list('typo').status).not.toBe(0);
  });

  it('npm test (and so npm run check) runs every file even when the shell exports FAE_TEST_TIER=quick', () => {
    const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>;
    expect(scripts.check).toMatch(/&& npm run test$/);
    // the exported value is overridden by the script's own assignment: list the files the `test` script would run
    const listCmd = scripts.test.replace(/\bvitest run\b/, 'vitest list --filesOnly');
    expect(listCmd).not.toBe(scripts.test);
    const r = spawnSync('sh', ['-c', listCmd], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FAE_TEST_TIER: 'quick', PATH: `${path.join(ROOT, 'node_modules/.bin')}:${process.env.PATH}` } });
    expect(r.status).toBe(0);
    const listed = r.stdout.split('\n').filter((l) => l.endsWith('.test.ts'));
    for (const heavy of Object.keys(tiers.heavy)) expect(listed, heavy).toContain(heavy);
  });
});

describe('npm run verify: steps and tiers', () => {
  it('runs its steps in one fixed order', () => {
    expect(STEPS.map((s) => s.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'D1', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'E1']);
    expect(stepsForTier('full').map((s) => s.id)).toEqual(STEPS.filter((s) => 'full' in s.tiers).map((s) => s.id));
    expect(() => stepsForTier('fast')).toThrow(/unknown tier/);
  });

  it('--preflight runs only read-only steps and no test; --quick is typecheck, format and the quick test tier', () => {
    const pre = stepsForTier('preflight');
    expect(pre.map((s) => s.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'E1']);
    expect(pre.every((s) => s.readOnly)).toBe(true);
    expect(stepsForTier('quick').map((s) => s.id)).toEqual(['P1', 'P3', 'Q0', 'Q2', 'Q3', 'F6', 'F7', 'E1']);
    expect(
      stepsForTier('quick')
        .filter((s) => s.required)
        .map((s) => s.id),
    ).toEqual(['Q0', 'Q2', 'Q3', 'F6', 'F7', 'E1']);
  });

  it('the full tier requires the gates CI runs, and never requires a render, gitleaks, CI or Graphify', () => {
    const full = stepsForTier('full');
    expect(full.filter((s) => s.required).map((s) => s.id)).toEqual(['P1', 'Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'D1', 'F6', 'F7', 'F8', 'F10', 'F11', 'E1']);
    for (const id of ['F9', 'F13', 'F12', 'P2', 'P3', 'P4']) expect(full.find((s) => s.id === id)?.required, id).toBe(false);
    expect(STEPS.filter((s) => s.scope !== 'local').map((s) => s.id)).toEqual(['P2', 'P3', 'P4']);
    expect(RENDER_NOT_RUN).toMatch(/FAE_PROJECTS_DIR/);
    expect(RENDER_NOT_RUN).toMatch(/production\.json/);
  });

  it('the docs fast check runs every docs test, and docs/TESTING.md names the same files', () => {
    const files = tracked();
    const docsTests = files.filter((f) => /^tests\/docs[^/]*\.test\.ts$/.test(f));
    expect(docsTests.length).toBeGreaterThan(1);
    for (const f of docsTests) expect(DOCS_FAST_CHECK, `${f} is missing from DOCS_FAST_CHECK`).toContain(f);
    for (const f of DOCS_FAST_CHECK) expect(files, `${f} is not tracked`).toContain(f);
    // every docs fast check command written in TESTING.md (the D1 row and the docs-only line) lists the same files
    const testing = fs.readFileSync(path.join(ROOT, 'docs/TESTING.md'), 'utf8');
    const commands = [...testing.matchAll(/`npx vitest run (tests\/docs\.test\.ts[^`]*)`/g)].map((m) => m[1]);
    expect(commands.length).toBeGreaterThanOrEqual(2);
    for (const c of commands) expect(c).toBe(DOCS_FAST_CHECK.join(' '));
  });

  it('parses its options; a usage error never runs anything', () => {
    expect(parseArgs([], {})).toEqual({ tier: 'full', workers: undefined, fetch: true, withRender: false, help: false });
    expect(parseArgs(['--preflight', '--no-fetch'], {})).toMatchObject({ tier: 'preflight', fetch: false });
    expect(parseArgs(['--quick', '--workers', '2'], {})).toMatchObject({ tier: 'quick', workers: 2 });
    expect(parseArgs(['--workers=3'], { FAE_TEST_WORKERS: '1' }).workers).toBe(3);
    expect(parseArgs([], { FAE_TEST_WORKERS: '1' }).workers).toBe(1);
    expect(parseArgs(['--with-render'], {}).withRender).toBe(true);
    expect(() => parseArgs(['--quick', '--preflight'], {})).toThrow(/exclude each other/);
    expect(() => parseArgs(['--workers', '0'], {})).toThrow(/positive integer/);
    expect(() => parseArgs([], { FAE_TEST_WORKERS: 'many' })).toThrow(/positive integer/);
    expect(() => parseArgs(['--full'], {})).toThrow(/unknown option/);
    // an option without its value, or one the tier would silently drop, is a usage error too
    expect(() => parseArgs(['--workers'], {})).toThrow(/positive integer, not ""/);
    expect(() => parseArgs(['--workers='], { FAE_TEST_WORKERS: '2' })).toThrow(/positive integer/);
    expect(parseArgs([], { FAE_TEST_WORKERS: '' }).workers).toBeUndefined();
    expect(() => parseArgs(['--quick', '--with-render'], {})).toThrow(/full tier/);
    expect(() => parseArgs(['--with-render', '--preflight'], {})).toThrow(/full tier/);
  });
});

describe('npm run verify: the local verdict', () => {
  const step = (id: string, status: string, required = true, scope = 'local'): StepResult => ({ id, status, required, scope });

  it('is pass only when every required local step passed', () => {
    expect(localVerdict([step('Q2', 'pass'), step('F6', 'pass')], [])).toMatchObject({ verdict: 'pass', exitCode: 0, line: 'pass — no test skipped' });
    expect(localVerdict([step('Q2', 'pass'), step('F10', 'skipped')], [])).toMatchObject({ verdict: 'incomplete', exitCode: 2 });
    expect(localVerdict([step('Q2', 'pass'), step('F6', 'blocked')], [])).toMatchObject({ verdict: 'incomplete', exitCode: 2 });
    expect(localVerdict([step('Q2', 'pass'), step('E1', 'not-run')], [])).toMatchObject({ verdict: 'incomplete', exitCode: 2 });
    expect(localVerdict([step('Q2', 'fail'), step('F6', 'skipped')], [])).toMatchObject({ verdict: 'fail', exitCode: 1 });
  });

  it('never hides a failure of an optional step, and ignores optional skips and the CI and Graphify steps', () => {
    expect(localVerdict([step('Q2', 'pass'), step('F12', 'fail', false)], []).verdict).toBe('fail');
    expect(localVerdict([step('Q2', 'pass'), step('F12', 'skipped', false), step('F9', 'not-run', false)], []).verdict).toBe('pass');
    expect(localVerdict([step('Q2', 'pass'), step('P2', 'skipped', false, 'ci'), step('P3', 'not-run', false, 'graphify')], []).verdict).toBe('pass');
    expect(() => localVerdict([step('Q2', 'passed')], [])).toThrow(/unknown status/);
  });

  it('lists every skipped test by name in the verdict line and never counts it as passed', () => {
    const v = localVerdict(
      [step('F6', 'pass')],
      [
        { file: 'tests/voice.test.ts', name: 'neural TTS › kokoro round trip' },
        { file: 'tests/dir-lock.test.ts', name: 'zombie lock' },
      ],
    );
    expect(v.verdict).toBe('pass');
    expect(v.line).toBe('pass — 2 tests skipped: tests/voice.test.ts › neural TTS › kokoro round trip; tests/dir-lock.test.ts › zombie lock');
    expect(localVerdict([step('P1', 'pass')], null).line).toBe('pass — every required step passed');
  });

  it('the Graphify verdict is never a pass', () => {
    expect(GRAPHIFY_NOT_CHECKED).toBe('not checked by this script (agent step)');
    expect(GRAPHIFY_NOT_CHECKED).not.toMatch(/\bpass/);
  });
});

describe('npm run verify: CI for the HEAD commit', () => {
  const job = (name: string, conclusion: string | null, steps = 6, status = 'completed') => ({
    name,
    status,
    conclusion,
    steps: Array.from({ length: steps }, () => ({ conclusion: conclusion ?? null })),
  });
  const run = (id: number, event: string, jobs: CiRun['jobs'], extra: Partial<CiRun> = {}): CiRun => ({
    id,
    path: '.github/workflows/ci.yml',
    name: 'ci',
    event,
    status: 'completed',
    created_at: '2026-12-14T21:24:33Z',
    jobs,
    ...extra,
  });
  const green = [job('static-and-unit', 'success'), job('integration-render', 'success'), job('secret-scan', 'success'), job('draft-film', 'skipped', 0)];

  it('classifies a failed job that executed no step as blocked (not started), as runs 49318965398 and 49318982810 were', () => {
    expect(classifyJob({ status: 'completed', conclusion: 'failure', steps: [] })).toBe('blocked (not started)');
    expect(classifyJob({ status: 'completed', conclusion: 'failure', steps: [{ conclusion: 'success' }, { conclusion: 'failure' }] })).toBe('failure');
    expect(classifyJob({ status: 'in_progress', conclusion: null, steps: [] })).toBe('in progress');
    expect(classifyJob({ status: 'completed', conclusion: 'skipped', steps: [] })).toBe('skipped');
    expect(classifyJob({ status: 'completed', conclusion: 'cancelled', steps: [] })).toBe('cancelled');
    const billing = [job('static-and-unit', 'failure', 0), job('integration-render', 'skipped', 0), job('draft-film', 'skipped', 0)];
    expect(ciVerdict([run(49318965398, 'push', billing), run(49318982810, 'pull_request', billing)]).verdict).toBe('blocked');
  });

  it('is success only when every required job succeeded; draft-film is never required', () => {
    const v = ciVerdict([run(49396483534, 'push', green)]);
    expect(v.verdict).toBe('success');
    expect(v.line).toBe('success — run 49396483534 (push): static-and-unit success, integration-render success, secret-scan success, draft-film skipped (not required)');
    // each run's jobs are keyed by job name, not the API's array: F12 reads `runs[i].jobs['secret-scan']`
    expect(v.runs[0].jobs['secret-scan']).toBe('success');
    expect(ciVerdict([run(1, 'push', green.slice(0, 2))]).verdict).toBe('incomplete'); // secret-scan missing
    expect(ciVerdict([run(1, 'push', [job('static-and-unit', 'success'), job('integration-render', 'cancelled'), job('secret-scan', 'success')])]).verdict).toBe('incomplete');
  });

  it('a failure wins over a running job; a running job over a missing one', () => {
    expect(ciVerdict([run(1, 'push', [job('static-and-unit', 'failure'), job('integration-render', null, 0, 'queued'), job('secret-scan', 'success')])]).verdict).toBe('failure');
    expect(ciVerdict([run(1, 'push', [job('static-and-unit', null, 3, 'in_progress'), job('secret-scan', 'success')], { status: 'in_progress' })]).verdict).toBe('in progress');
    expect(ciVerdict([]).verdict).toBe('none');
  });

  it('reads the newest ci.yml run per event and ignores other workflows', () => {
    const old = run(1, 'push', [job('static-and-unit', 'failure'), job('integration-render', 'skipped', 0), job('secret-scan', 'success')], { created_at: '2026-12-14T10:00:00Z' });
    const rerun = run(2, 'push', green, { created_at: '2026-12-14T11:00:00Z' });
    const other = run(3, 'dynamic', [job('static-and-unit', 'failure')], { path: 'dynamic/dependabot/dependabot-updates', name: 'Dependabot Updates' });
    expect(ciVerdict([old, rerun, other]).verdict).toBe('success');
    expect(ciVerdict([rerun, run(4, 'pull_request', [job('static-and-unit', 'failure'), ...green.slice(1)])]).verdict).toBe('failure');
  });

  // Regression (Graphify review of pull request 7, G7-39): verify.mjs keeps one run per event before ciVerdict sees the
  // runs, and of two runs created in the same second (created_at has whole seconds) it kept the one the API listed
  // first, which is the older one when the API lists the lower id first. The API documents no order.
  it('verify.mjs reads the newer of two ci.yml runs created in the same second, whatever order the API lists them in', () => {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-ci-tie-'));
    try {
      // a scratch repository with a github.com origin, and a gh on PATH that answers the two queries readCi makes
      const repo = path.join(t, 'repo');
      fs.mkdirSync(repo);
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'GIT_DIR' && k !== 'GIT_WORK_TREE'));
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env });
      git('init', '-q', '-b', 'work');
      fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
      git('add', 'a.txt');
      git('-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a');
      git('remote', 'add', 'origin', 'https://github.com/acme/tool.git');
      const ok = (name: string) => ({ name, status: 'completed', conclusion: 'success', steps: [{ conclusion: 'success' }] });
      const jobs = {
        100: [{ name: 'static-and-unit', status: 'completed', conclusion: 'failure', steps: [{ conclusion: 'failure' }] }, ok('integration-render'), ok('secret-scan')],
        200: [ok('static-and-unit'), ok('integration-render'), ok('secret-scan')],
      };
      const ciRun = (id: number) => ({ id, path: '.github/workflows/ci.yml', name: 'ci', event: 'push', status: 'completed', created_at: '2026-12-18T09:14:56Z' });
      const ciLine = (ids: number[]) => {
        const bin = path.join(t, `bin-${ids.join('-')}`);
        fs.mkdirSync(bin);
        const gh = [
          '#!/usr/bin/env node',
          'const [cmd, p] = process.argv.slice(2);',
          "if (cmd === '--version') { console.log('gh version 0.0.0 (stub)'); process.exit(0); }",
          `if (cmd === 'api' && p.includes('/actions/runs?head_sha=')) { console.log(${JSON.stringify(JSON.stringify({ workflow_runs: ids.map(ciRun) }))}); process.exit(0); }`,
          `const jobs = ${JSON.stringify(jobs)}; const m = /\\/actions\\/runs\\/(\\d+)\\/jobs/.exec(p ?? '');`,
          "if (cmd === 'api' && m && jobs[m[1]]) { console.log(JSON.stringify({ jobs: jobs[m[1]] })); process.exit(0); }",
          "console.error('HTTP 404: Not Found'); process.exit(1);",
        ].join('\n');
        fs.writeFileSync(path.join(bin, 'gh'), gh + '\n', { mode: 0o755 });
        const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/verify.mjs'), '--preflight', '--no-fetch'], {
          cwd: ROOT,
          encoding: 'utf8',
          env: { ...env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_DIR: path.join(repo, '.git'), GIT_WORK_TREE: repo },
        });
        // the run writes its report to output/verify/: remove it
        const report = /report: (output\/verify\/\S+)\.md/.exec(r.stderr)?.[1];
        if (report) for (const ext of ['.md', '.json']) fs.rmSync(path.join(ROOT, report + ext), { force: true });
        return r.stdout.split('\n').find((l) => l.startsWith('- **CI for HEAD:**')) ?? r.stderr;
      };
      const newer = '- **CI for HEAD:** success — run 200 (push): static-and-unit success, integration-render success, secret-scan success';
      expect(ciLine([200, 100])).toBe(newer);
      expect(ciLine([100, 200])).toBe(newer);
    } finally {
      fs.rmSync(t, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('npm run verify: the vitest report', () => {
  const root = '/work/repo';
  const report = (results: { file: string; status: string; tests: [string, string, string?][] }[]) => ({
    testResults: results.map((r) => ({
      name: `${root}/${r.file}`,
      status: r.status,
      assertionResults: r.tests.map(([title, status, failure]) => ({ ancestorTitles: ['suite'], title, status, failureMessages: failure ? [failure] : [] })),
    })),
  });
  const TIMEOUT = 'Error: Test timed out in 60000ms.\nIf this is a long-running test, pass a timeout value';

  it('lists skipped tests with how to enable them, and counts only passed tests as passed', () => {
    const a = vitestAudit(
      report([
        {
          file: 'tests/voice.test.ts',
          status: 'passed',
          tests: [
            ['kokoro', 'skipped'],
            ['flite', 'passed'],
          ],
        },
        { file: 'tests/new.test.ts', status: 'passed', tests: [['later', 'todo']] },
      ]),
      root,
    );
    expect(a).toMatchObject({ files: 2, total: 3, passed: 1, failed: [], timeoutOnly: false });
    expect(a.skipped).toEqual([
      { file: 'tests/voice.test.ts', name: 'suite › kokoro', hint: 'needs the local speech models: npm run fae -- models fetch' },
      { file: 'tests/new.test.ts', name: 'suite › later', hint: 'see the skip condition in the test file' },
    ]);
  });

  it('a timeout-only failure re-run alone is "timeout-under-load": blocked, so the verdict is incomplete, never pass', () => {
    const slow = vitestAudit(
      report([
        {
          file: 'tests/shot-qc.test.ts',
          status: 'failed',
          tests: [
            ['dark', 'failed', TIMEOUT],
            ['ok', 'passed'],
          ],
        },
      ]),
      root,
    );
    expect(slow.timeoutOnly).toBe(true);
    const clean = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'passed', tests: [['dark', 'passed']] }]), root);
    const s = testStepStatus(1, slow, { exitCode: 0, audit: clean });
    expect(s.status).toBe('blocked');
    expect(s.reason).toMatch(/^timeout-under-load: 1 test\(s\) timed out under load and passed when re-run alone/);
    expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], []).verdict).toBe('incomplete');
    expect(testStepStatus(1, slow, { exitCode: 1, audit: slow }).status).toBe('fail');
    expect(testStepStatus(1, slow).status).toBe('fail'); // no re-run: a failure
  });

  it('any other failure is a fail; so is a missing report or an error outside any test', () => {
    const mixed = vitestAudit(
      report([
        {
          file: 'tests/a.test.ts',
          status: 'failed',
          tests: [
            ['slow', 'failed', TIMEOUT],
            ['wrong', 'failed', 'AssertionError: expected 1 to be 2'],
          ],
        },
      ]),
      root,
    );
    expect(mixed.timeoutOnly).toBe(false);
    expect(testStepStatus(1, mixed).reason).toMatch(/^tests\/a\.test\.ts › suite › slow \(timeout\); tests\/a\.test\.ts › suite › wrong; /);
    const broken = vitestAudit({ testResults: [{ name: `${root}/tests/b.test.ts`, status: 'failed', message: 'SyntaxError: Unexpected token\n at …', assertionResults: [] }] }, root);
    expect(broken.fileErrors).toEqual([{ file: 'tests/b.test.ts', message: 'SyntaxError: Unexpected token' }]);
    expect(broken.timeoutOnly).toBe(false);
    expect(testStepStatus(1, broken).status).toBe('fail');
    expect(testStepStatus(1, null).status).toBe('fail');
    const green = vitestAudit(report([{ file: 'tests/a.test.ts', status: 'passed', tests: [['x', 'passed']] }]), root);
    expect(testStepStatus(0, green)).toEqual({ status: 'pass', reason: '1 files, 1 passed, 0 failed, 0 skipped' });
    expect(testStepStatus(1, green).status).toBe('fail');
  });

  it('an error of the file next to a timed-out test is listed and fails: it is not timeout-under-load', () => {
    // vitest 5.1.2 --reporter=json, captured from a real run (paths rewritten, stack trimmed): the file's afterAll hook
    // threw and one of its tests timed out. vitest reports the hook's error as the file's message, next to that test.
    const slow =
      'TestTimeoutError: Test timed out in 100ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".\n    at task (file:///work/repo/node_modules/vitest/dist/chunks/run.zBhXlcZQ.js:2763:43)\n    at /work/repo/tests/cleanup.test.ts:3:1';
    const first = {
      numTotalTestSuites: 1,
      numPassedTestSuites: 0,
      numFailedTestSuites: 1,
      numPendingTestSuites: 0,
      numTotalTests: 2,
      numPassedTests: 1,
      numFailedTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      snapshot: {
        added: 0,
        failure: false,
        filesAdded: 0,
        filesRemoved: 0,
        filesRemovedList: [],
        filesUnmatched: 0,
        filesUpdated: 0,
        matched: 0,
        total: 0,
        unchecked: 0,
        uncheckedKeysByFile: [],
        unmatched: 0,
        updated: 0,
        didUpdate: false,
      },
      startTime: 1797536882977,
      success: false,
      testResults: [
        {
          assertionResults: [
            { ancestorTitles: [], fullName: 'slow', status: 'failed', title: 'slow', duration: 104.05669499999999, failureMessages: [slow], meta: {}, tags: [], benchmarks: [] },
            { ancestorTitles: [], fullName: 'ok', status: 'passed', title: 'ok', duration: 0.304963999999984, failureMessages: [], meta: {}, tags: [], benchmarks: [] },
          ],
          startTime: 1797536883142,
          endTime: 1797536883246.305,
          status: 'failed',
          message: 'afterAll cleanup failed: file-level failure',
          name: `${root}/tests/cleanup.test.ts`,
        },
      ],
    };
    // the file re-run alone passes, as the real re-run did: the old code then said "blocked" and named no hook error
    const passing = first.testResults[0].assertionResults.map((a) => ({ ...a, status: 'passed', failureMessages: [] }));
    const rerun = { exitCode: 0, audit: vitestAudit({ ...first, success: true, testResults: [{ ...first.testResults[0], status: 'passed', message: '', assertionResults: passing }] }, root) };
    const audit = vitestAudit(first, root);
    expect(audit.fileErrors).toEqual([{ file: 'tests/cleanup.test.ts', message: 'afterAll cleanup failed: file-level failure' }]);
    expect(audit.failed).toEqual([{ file: 'tests/cleanup.test.ts', name: 'slow', timeout: true, message: 'TestTimeoutError: Test timed out in 100ms.' }]);
    expect(audit.timeoutOnly).toBe(false);
    expect(testStepStatus(1, audit, rerun)).toEqual({
      status: 'fail',
      reason: 'tests/cleanup.test.ts: afterAll cleanup failed: file-level failure; tests/cleanup.test.ts › slow (timeout); 1 files, 1 passed, 1 failed, 0 skipped',
    });
    // the file's own hook timing out is an error of the file too, as it already was with no failed test
    const hookMessage = 'Hook timed out in 100ms.\nIf this is a long-running hook, pass a timeout value as the last argument or configure it globally with "hookTimeout".';
    const hook = vitestAudit({ ...first, testResults: [{ ...first.testResults[0], message: hookMessage }] }, root);
    expect(hook).toMatchObject({ fileErrors: [{ file: 'tests/cleanup.test.ts', message: 'Hook timed out in 100ms.' }], timeoutOnly: false });
    expect(testStepStatus(1, hook, rerun).status).toBe('fail');
    // when only tests failed, vitest writes an empty message: a timed-out test alone stays timeout-under-load
    const onlyTimeout = vitestAudit({ ...first, testResults: [{ ...first.testResults[0], message: '' }] }, root);
    expect(onlyTimeout).toMatchObject({ fileErrors: [], timeoutOnly: true });
    expect(testStepStatus(1, onlyTimeout, rerun).status).toBe('blocked');
  });

  // vitest 5.1.2 runs with the reporters of step F6, captured from real runs (paths rewritten, stacks trimmed). In each
  // run one test timed out under load (it passed when re-run alone) and the JSON report shows nothing else: every file
  // has an empty message and no other test failed. Only vitest's reporter API has the other errors, which
  // scripts/lib/vitest-errors-reporter.mjs wrote (runErrors).
  const slowTest = () => ({
    ancestorTitles: [],
    fullName: 'slow',
    status: 'failed',
    title: 'slow',
    duration: 304.83,
    failureMessages: ['TestTimeoutError: Test timed out in 300ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".'],
    meta: {},
    tags: [],
    benchmarks: [],
  });
  const otherTest = (title: string, ancestorTitles: string[] = [], status = 'passed') => ({
    ancestorTitles,
    fullName: [...ancestorTitles, title].join(' '),
    status,
    title,
    ...(status === 'passed' ? { duration: 1.85 } : {}),
    failureMessages: [],
    meta: {},
    tags: [],
    benchmarks: [],
  });
  const fileResult = <A>(file: string, status: string, assertionResults: A[]) => ({
    assertionResults,
    startTime: 1797541914697,
    endTime: 1797541915007.83,
    status,
    message: '',
    name: `${root}/${file}`,
  });
  const jsonReport = <T>([suites, passedSuites, failedSuites]: number[], [tests, passed, failed, pending]: number[], testResults: T[]) => ({
    numTotalTestSuites: suites,
    numPassedTestSuites: passedSuites,
    numFailedTestSuites: failedSuites,
    numPendingTestSuites: 0,
    numTotalTests: tests,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: pending,
    numTodoTests: 0,
    startTime: 1797541914470,
    success: failedSuites === 0 && failed === 0,
    testResults,
  });
  const stack = (message: string, at: string) => `${message}\n    at ${root}/${at}\n    at wrapper (file://${root}/node_modules/vitest/dist/chunks/run.zBhXlcZQ.js:2219:28)`;
  // the timed-out test passed when re-run alone
  const cleanRerun = () => ({ exitCode: 0, audit: vitestAudit(jsonReport([1, 1, 0], [1, 1, 0, 0], [fileResult('tests/x.test.ts', 'passed', [otherTest('slow')])]), root) });

  it('an error the JSON report leaves out fails next to a timed-out test: a describe block hook, an unhandled rejection', () => {
    const cases = [
      {
        // a describe block's afterAll threw: vitest counts the block as a failed suite but writes no message for it
        report: jsonReport([2, 0, 2], [2, 1, 1, 0], [fileResult('tests/a.test.ts', 'failed', [otherTest('ok', ['cleanup suite']), slowTest()])]),
        runErrors: {
          reason: 'failed',
          suites: [{ file: `${root}/tests/a.test.ts`, suite: 'cleanup suite', error: stack('Error: describe-level afterAll failed: cleanup', 'tests/a.test.ts:6:39') }],
          unhandled: [],
        },
        reason: 'tests/a.test.ts: describe "cleanup suite": Error: describe-level afterAll failed: cleanup; tests/a.test.ts › slow (timeout); 1 files, 1 passed, 1 failed, 0 skipped',
      },
      {
        // a describe block's beforeAll threw: its test is reported as skipped, with no word on why
        report: jsonReport([2, 0, 2], [2, 0, 1, 1], [fileResult('tests/b.test.ts', 'failed', [otherTest('needs the setup', ['setup suite'], 'skipped'), slowTest()])]),
        runErrors: {
          reason: 'failed',
          suites: [{ file: `${root}/tests/b.test.ts`, suite: 'setup suite', error: stack('Error: describe-level beforeAll failed: setup', 'tests/b.test.ts:5:40') }],
          unhandled: [],
        },
        reason: 'tests/b.test.ts: describe "setup suite": Error: describe-level beforeAll failed: setup; tests/b.test.ts › slow (timeout); 1 files, 0 passed, 1 failed, 1 skipped',
      },
      {
        // a rejection left unhandled in a file whose tests all passed: the re-run covers only the timed-out test's file
        report: jsonReport(
          [2, 1, 1],
          [4, 3, 1, 0],
          [
            fileResult('tests/c-rejects.test.ts', 'passed', [otherTest('passes but leaves a rejection unhandled'), otherTest('passes')]),
            fileResult('tests/c-slow.test.ts', 'failed', [slowTest(), otherTest('ok')]),
          ],
        ),
        runErrors: {
          reason: 'failed',
          suites: [],
          unhandled: [{ file: `${root}/tests/c-rejects.test.ts`, type: 'Unhandled Rejection', error: stack('Error: unhandled rejection in a passing file', 'tests/c-rejects.test.ts:3:18') }],
        },
        reason: 'tests/c-rejects.test.ts: Unhandled Rejection: Error: unhandled rejection in a passing file; tests/c-slow.test.ts › slow (timeout); 2 files, 3 passed, 1 failed, 0 skipped',
      },
      {
        // a rejection left unhandled in the timed-out test's own file
        report: jsonReport([1, 0, 1], [2, 1, 1, 0], [fileResult('tests/d.test.ts', 'failed', [otherTest('passes but leaves a rejection unhandled'), slowTest()])]),
        runErrors: {
          reason: 'failed',
          suites: [],
          unhandled: [{ file: `${root}/tests/d.test.ts`, type: 'Unhandled Rejection', error: stack('Error: unhandled rejection next to a timed-out test', 'tests/d.test.ts:4:47') }],
        },
        reason: 'tests/d.test.ts: Unhandled Rejection: Error: unhandled rejection next to a timed-out test; tests/d.test.ts › slow (timeout); 1 files, 1 passed, 1 failed, 0 skipped',
      },
    ];
    for (const c of cases) {
      // the JSON report alone looks like timeouts only: the old code re-ran the file and said timeout-under-load
      expect(testStepStatus(1, vitestAudit(c.report, root), cleanRerun()).status, c.reason).toBe('blocked');
      const audit = vitestAudit(c.report, root, c.runErrors);
      expect(audit.timeoutOnly, c.reason).toBe(false);
      expect(testStepStatus(1, audit, cleanRerun())).toEqual({ status: 'fail', reason: c.reason });
    }
    // a timed-out test on its own is still timeout-under-load: the reporter found no other error
    const alone = vitestAudit(jsonReport([1, 0, 1], [2, 1, 1, 0], [fileResult('tests/e.test.ts', 'failed', [slowTest(), otherTest('ok')])]), root, { reason: 'failed', suites: [], unhandled: [] });
    expect(alone).toMatchObject({ fileErrors: [], timeoutOnly: true });
    expect(testStepStatus(1, alone, cleanRerun()).status).toBe('blocked');
  });

  it('a missing or unreadable report of the errors reporter is a fail, never timeout-under-load', () => {
    const report = jsonReport([1, 0, 1], [2, 1, 1, 0], [fileResult('tests/e.test.ts', 'failed', [slowTest(), otherTest('ok')])]);
    const missing = { file: 'scripts/lib/vitest-errors-reporter.mjs', message: 'no readable report of the errors outside tests (describe-level hooks, unhandled errors)' };
    for (const unreadable of [null, {}, { reason: 'failed', suites: [] }, { suites: 'x', unhandled: [] }] as unknown as (VitestRunErrors | null)[]) {
      const audit = vitestAudit(report, root, unreadable);
      expect(audit, JSON.stringify(unreadable)).toMatchObject({ fileErrors: [missing], timeoutOnly: false });
      expect(testStepStatus(1, audit, cleanRerun())).toEqual({
        status: 'fail',
        reason: `${missing.file}: ${missing.message}; tests/e.test.ts › slow (timeout); 1 files, 1 passed, 1 failed, 0 skipped`,
      });
    }
    // also after a clean run: the step has no record of the errors outside tests
    const green = jsonReport([1, 1, 0], [1, 1, 0, 0], [fileResult('tests/e.test.ts', 'passed', [otherTest('ok')])]);
    expect(testStepStatus(0, vitestAudit(green, root, null)).status).toBe('fail');
    expect(testStepStatus(0, vitestAudit(green, root, { reason: 'passed', suites: [], unhandled: [] }))).toEqual({ status: 'pass', reason: '1 files, 1 passed, 0 failed, 0 skipped' });
    // a run without that reporter (the re-run alone, which its exit code judges) records nothing
    expect(vitestAudit(report, root).fileErrors).toEqual([]);
  });

  it('vitestRunErrors reads describe-block errors and unhandled errors from vitest’s reporter API', () => {
    const module = { type: 'module' };
    const outer = { type: 'suite', name: 'outer', parent: module, errors: () => [] };
    const inner = { type: 'suite', name: 'inner', parent: outer, errors: () => [{ name: 'Error', message: 'cleanup failed', stack: 'Error: cleanup failed\n    at hook' }] };
    const other = { type: 'suite', name: 'other', parent: module, errors: () => [{ message: 'no stack' }] };
    const modules = [{ moduleId: `${root}/tests/a.test.ts`, children: { allSuites: () => [outer, inner, other] } }];
    const unhandled = [
      { type: 'Unhandled Rejection', name: 'Error', message: 'left unhandled', stack: 'Error: left unhandled\n    at test', VITEST_TEST_PATH: `${root}/tests/b.test.ts`, VITEST_TEST_NAME: 'b' },
      { type: 'Uncaught Exception', message: 'thrown outside any test file' },
      {},
    ];
    const errors = vitestRunErrors(modules, unhandled, 'failed');
    expect(errors).toEqual({
      reason: 'failed',
      suites: [
        { file: `${root}/tests/a.test.ts`, suite: 'outer › inner', error: 'Error: cleanup failed\n    at hook' },
        { file: `${root}/tests/a.test.ts`, suite: 'other', error: 'no stack' },
      ],
      unhandled: [
        { file: `${root}/tests/b.test.ts`, type: 'Unhandled Rejection', error: 'Error: left unhandled\n    at test' },
        { file: null, type: 'Uncaught Exception', error: 'thrown outside any test file' },
        { file: null, type: 'Unhandled Error', error: 'unknown error' },
      ],
    });
    expect(vitestAudit({ testResults: [] }, root, errors).fileErrors).toEqual([
      { file: 'tests/a.test.ts', message: 'describe "outer › inner": Error: cleanup failed' },
      { file: 'tests/a.test.ts', message: 'describe "other": no stack' },
      { file: 'tests/b.test.ts', message: 'Unhandled Rejection: Error: left unhandled' },
      { file: '(no test file)', message: 'Uncaught Exception: thrown outside any test file' },
      { file: '(no test file)', message: 'Unhandled Error: unknown error' },
    ]);
    expect(vitestRunErrors([])).toEqual({ reason: null, suites: [], unhandled: [] });
  });

  it('verify runs vitest with a reporter that records what the JSON report leaves out (real vitest)', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-vitest-')));
    try {
      fs.writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { include: ['*.test.mjs'], globals: true, testTimeout: 100 } };\n");
      const hooks = [
        "describe('setup', () => {",
        "  beforeAll(() => { throw new Error('setup failed'); });",
        "  it('needs the setup', () => {});",
        '});',
        "describe('cleanup', () => {",
        "  describe('inner', () => {",
        "    it('ok', () => {});",
        "    afterAll(() => { throw new Error('cleanup failed'); });",
        '  });',
        '});',
        "it('slow', () => new Promise((resolve) => setTimeout(resolve, 600)));",
      ];
      fs.writeFileSync(path.join(dir, 'hooks.test.mjs'), hooks.join('\n') + '\n');
      fs.writeFileSync(path.join(dir, 'rejects.test.mjs'), "it('passes', () => { Promise.reject(new Error('left unhandled')); });\n");
      const out = path.join(dir, 'out', 'run.json');
      const v = vitestRunArgs(ROOT, out, ['--maxWorkers=1']);
      // the reporters of step F6: the log, the JSON report, and the errors reporter, loaded from the repository
      expect(v.args).toEqual(['run', '--reporter=default', '--reporter=json', `--outputFile.json=${out}`, `--reporter=${ROOT}/${VITEST_ERRORS_REPORTER}`, '--maxWorkers=1']);
      expect(fs.existsSync(path.join(ROOT, VITEST_ERRORS_REPORTER))).toBe(true);
      expect(v.errorsFile).toBe(path.join(dir, 'out', 'run.errors.json'));
      expect(v.env).toEqual({ [VITEST_ERRORS_ENV]: v.errorsFile });
      const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), ...v.args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...v.env } });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(1);
      const report = JSON.parse(fs.readFileSync(out, 'utf8'));
      // the JSON report alone shows one timed-out test and nothing else
      expect(vitestAudit(report, dir)).toMatchObject({ fileErrors: [], failed: [{ file: 'hooks.test.mjs', name: 'slow', timeout: true }], timeoutOnly: true });
      const audit = vitestAudit(report, dir, JSON.parse(fs.readFileSync(v.errorsFile, 'utf8')));
      expect(audit.fileErrors).toEqual([
        { file: 'hooks.test.mjs', message: 'describe "setup": Error: setup failed' },
        { file: 'hooks.test.mjs', message: 'describe "cleanup › inner": Error: cleanup failed' },
        { file: 'rejects.test.mjs', message: 'Unhandled Rejection: Error: left unhandled' },
      ]);
      expect(testStepStatus(r.status, audit, { exitCode: 0, audit: vitestAudit({ testResults: [] }, dir) }).status).toBe('fail');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Review of the reporter fix: one timeout message among a test's failures made the whole test count as a timeout,
  // so a test that timed out and also failed for another reason came out as timeout-under-load once it passed alone
  it('a timed-out test that also failed for another reason (an afterEach hook, a soft assertion) is a fail, not timeout-under-load', () => {
    const TEST_TIMEOUT = 'TestTimeoutError: Test timed out in 300ms.\nIf this is a long-running test, pass a timeout value';
    const withFailures = (failureMessages: string[]) => ({
      testResults: [{ name: `${root}/tests/e.test.ts`, status: 'failed', message: '', assertionResults: [{ ancestorTitles: ['suite'], title: 'slow', status: 'failed', failureMessages }] }],
    });
    const clean = vitestAudit(report([{ file: 'tests/e.test.ts', status: 'passed', tests: [['slow', 'passed']] }]), root);
    // as vitest 5.1.2 reports them: the timeout, then the hook's error; a soft assertion, then the timeout
    for (const messages of [
      [TEST_TIMEOUT, 'Error: afterEach cleanup failed\n    at tests/e.test.ts:4:9'],
      ['AssertionError: expected 1 to be 2 // Object.is equality', TEST_TIMEOUT],
    ]) {
      const audit = vitestAudit(withFailures(messages), root);
      expect(audit.failed).toMatchObject([{ file: 'tests/e.test.ts', name: 'suite › slow', timeout: false }]);
      expect(audit.timeoutOnly).toBe(false);
      expect(testStepStatus(1, audit, { exitCode: 0, audit: clean }).status).toBe('fail');
    }
    // a test timeout and a hook timeout of the same test are still timeouts only
    const both = vitestAudit(withFailures([TEST_TIMEOUT, 'Error: Hook timed out in 10000ms.\nIf this is a long-running hook, pass a timeout value']), root);
    expect(both.failed).toMatchObject([{ timeout: true }]);
    expect(both.timeoutOnly).toBe(true);
    expect(testStepStatus(1, both, { exitCode: 0, audit: clean }).status).toBe('blocked');
  });

  it('requires the Blender-gated tests when the branch changes Blender code', () => {
    const skipped = [{ file: 'tests/cycles-blender5.test.ts', name: 'cycles adapter › renders' }];
    expect(gatedSkips(skipped, ['src/engines/cycles/blender/acting.py'])).toEqual([{ gate: 'blender', enable: GATES[0].enable, touched: ['src/engines/cycles/blender/acting.py'], tests: skipped }]);
    // the hint names both causes: Blender itself, and the MakeHuman assets a worktree lacks
    expect(GATES[0].enable).toMatch(/scripts\/setup-blender\.sh/);
    expect(GATES[0].enable).toMatch(/FAE_MAKEHUMAN_DIR/);
    expect(gatedSkips(skipped, ['poc/character-visual/blender/tests.py'])).toHaveLength(1);
    // every Python file counts (docs/TESTING.md): the gated tests run Blender scripts outside the directories listed,
    // tests/blender/face_corrections.py with the character-detail and character generation scripts it imports (G7-30)
    const face = [{ file: 'tests/face-corrections-blender.test.ts', name: 'face corrections' }];
    for (const py of ['tests/blender/face_corrections.py', 'src/engines/character-detail/blender/head_export.py', 'src/engines/character/generation/blender/vertex_labels.py'])
      expect(gatedSkips(face, [py]), py).toHaveLength(1);
    // findBlender (src/engines/cycles/blender.ts) decides whether these tests skip at all
    expect(gatedSkips(skipped, ['src/engines/cycles/blender.ts'])).toHaveLength(1);
    expect(gatedSkips(skipped, ['src/engines/cycles/render-shot.ts'])).toHaveLength(1);
    expect(gatedSkips(skipped, ['src/pipeline/runner.ts', 'docs/TESTING.md'])).toEqual([]);
    expect(gatedSkips([{ file: 'tests/voice.test.ts', name: 'kokoro' }], ['src/engines/cycles/blender/acting.py'])).toEqual([]);
  });

  it('counts a change to a Blender-gated test file itself as Blender code', () => {
    // the gated test was skipped, so its own changed lines never ran: no pass
    const skipped = [
      { file: 'tests/cycles-blender5.test.ts', name: 'cycles adapter › renders' },
      { file: 'tests/face-corrections-blender.test.ts', name: 'face corrections' },
    ];
    for (const f of GATES[0].tests) {
      expect(gatedSkips(skipped, [f]), f).toEqual([{ gate: 'blender', enable: GATES[0].enable, touched: [f], tests: skipped }]);
      expect(skipAudit(skipped, [f], 'full').status, f).toBe('blocked');
    }
    // another test file is not the gate's code
    expect(gatedSkips(skipped, ['tests/verify.test.ts'])).toEqual([]);
  });

  it('F7 never claims that no gated code changed when origin/main could not be compared', () => {
    const blender = { file: 'tests/cycles-blender5.test.ts', name: 'cycles adapter › renders' };
    const voice = { file: 'tests/voice.test.ts', name: 'kokoro' };
    // no origin/main (changed files unknown): a skipped gated test cannot be ruled out as covering changed code
    const unknown = skipAudit([blender, voice], null, 'full');
    expect(unknown.status).toBe('blocked');
    expect(unknown.reason).toMatch(/no origin\/main to compare with/);
    expect(unknown.reason).toMatch(/1 of its gated tests were skipped/);
    expect(unknown.reason).not.toMatch(/none is gated/);
    // no gated test among the skips: a pass, which claims only that, not that the branch changed nothing gated
    const ungated = skipAudit([voice], null, 'full');
    expect(ungated.status).toBe('pass');
    expect(ungated.reason).not.toMatch(/by a change in this branch/);
    expect(ungated.reason).toMatch(/none is a gated test/);
    // with the change set known, the result is the one gatedSkips gives
    expect(skipAudit([blender], ['src/engines/cycles/blender/acting.py'], 'full').status).toBe('blocked');
    expect(skipAudit([blender], ['src/pipeline/runner.ts'], 'full')).toEqual({
      status: 'pass',
      reason: '1 skipped test(s) listed below with how to enable them; none is gated by a change in this branch',
    });
    expect(skipAudit([], null, 'quick').reason).toMatch(/^no test skipped; the quick tier leaves out/);
  });
});

describe('npm run verify: git, environment and report helpers', () => {
  const state = (over: Partial<GitState> = {}): GitState => ({
    branch: 'claude/x',
    porcelain: [],
    upstream: 'origin/claude/x',
    upstreamGone: false,
    aheadBehindUpstream: [0, 0],
    aheadBehindMain: [3, 0],
    shallow: false,
    fetchError: null,
    ...over,
  });

  it('a clean tree passes; uncommitted tracked changes block the verdict; the rest are warnings', () => {
    expect(assessGit(state())).toEqual({ status: 'pass', reason: 'claude/x; 0 ahead / 0 behind origin/claude/x; 3 ahead / 0 behind origin/main', warnings: [] });
    expect(assessGit(state({ porcelain: [' M src/a.ts', '?? notes.txt'] })).status).toBe('blocked');
    const w = assessGit(state({ porcelain: ['?? node_modules'], aheadBehindUpstream: [2, 1], shallow: true, fetchError: 'offline' }));
    expect(w.status).toBe('pass');
    expect(w.warnings.join('\n')).toMatch(/diverged from origin\/claude\/x: 2 ahead, 1 behind — merge, never force-push/);
    expect(w.warnings.join('\n')).toMatch(/shallow clone/);
    expect(w.warnings.join('\n')).toMatch(/untracked, not ignored: node_modules/);
    expect(assessGit(state({ upstream: null, upstreamGone: true, aheadBehindUpstream: null })).warnings).toEqual([
      'the upstream of claude/x is gone (deleted on merge?): push with -u to re-create it',
    ]);
  });

  it('the end guard fails when the run changed the working tree', () => {
    expect(endGuard(['?? node_modules'], ['?? node_modules']).status).toBe('pass');
    const g = endGuard(['?? node_modules'], ['?? node_modules', ' M projects/archive-001-the-last-signal/production.json']);
    expect(g.status).toBe('fail');
    expect(g.reason).toBe('verification modified the working tree: now " M projects/archive-001-the-last-signal/production.json"');
    expect(endGuard([' M a.ts'], []).status).toBe('fail');
  });

  it('reads worktrees, GitHub remotes, Node ranges and npm audit results', () => {
    const wt = parseWorktrees(
      'worktree /r\nHEAD 7d6ba09aa\nbranch refs/heads/claude/x\n\nworktree /r/.claude/worktrees/a\nHEAD 3ba5b56bb\nbranch refs/heads/pkg\nlocked\n\nworktree /r/w2\nHEAD abc\ndetached\n',
    );
    expect(wt).toEqual([
      { path: '/r', head: '7d6ba09aa', branch: 'claude/x', locked: false, detached: false },
      { path: '/r/.claude/worktrees/a', head: '3ba5b56bb', branch: 'pkg', locked: true, detached: false },
      { path: '/r/w2', head: 'abc', branch: null, locked: false, detached: true },
    ]);
    expect(githubRepo('https://github.com/owner/repo')).toBe('owner/repo');
    expect(githubRepo('https://github.com/owner/repo.git')).toBe('owner/repo');
    // scp-like SSH remote (host:path); written without a user so tests/repo-hygiene.test.ts sees no e-mail-shaped text
    expect(githubRepo('github.com:owner/my.repo.git')).toBe('owner/my.repo');
    expect(githubRepo('http://proxy@127.0.0.1:1234/git/owner/repo')).toBe('owner/repo');
    expect(githubRepo('https://gitlab.com/owner/repo')).toBeNull();
    expect(nodeSatisfies('v22.23.5', '>=22.12')).toBe(true);
    expect(nodeSatisfies('v22.11.0', '>=22.12')).toBe(false);
    expect(nodeSatisfies('v24.0.0', '>=22.12.1')).toBe(true);
    expect(nodeSatisfies('v22.23.5', '^22')).toBeNull();
    expect(npmAuditStatus(0, 'found 0 vulnerabilities\n').status).toBe('pass');
    expect(npmAuditStatus(1, 'npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org failed').status).toBe('skipped');
    expect(npmAuditStatus(1, '1 high severity vulnerability\nRun `npm audit fix`')).toEqual({ status: 'fail', reason: 'Run `npm audit fix`' });
    expect(npmAuditStatus(1, 'npm ERR! audit endpoint returned an error').status).toBe('skipped');
    expect(npmAuditStatus(1, 'npm error code EAI_AGAIN\nnpm error syscall getaddrinfo').status).toBe('skipped');
    // an advisory that mentions the network is still an advisory: a failure, never "registry unreachable"
    const advisory = 'undici  <6.21.1\nSeverity: high\nmemory leak when a network socket hang up (ECONNRESET) interrupts a request\nnode_modules/undici\n\n1 high severity vulnerability';
    expect(npmAuditStatus(1, advisory)).toEqual({ status: 'fail', reason: '1 high severity vulnerability' });
  });

  it('redacts the repository and home paths, longest first, only at path boundaries', () => {
    const pairs: [string, string][] = [
      ['/srv/u', '~'],
      ['/srv/u/repo/.claude/worktrees/w', '.'],
      ['/srv/u/repo', '<repository>'],
    ];
    expect(redact('at /srv/u/repo/.claude/worktrees/w/tests/a.test.ts:3 and /srv/u/repo/x and /srv/u/.cache', pairs)).toBe('at ./tests/a.test.ts:3 and <repository>/x and ~/.cache');
    expect(redact('"/srv/u" /srv/u2/x /srv/username /srv/u/repository', pairs)).toBe('"~" /srv/u2/x /srv/username ~/repository');
    // a path that ends a sentence is still a path; a file extension is not a boundary
    expect(
      redact('run npm ci in /srv/u/repo. Home is /srv/u.\n/srv/u/repo.git', [
        ['/srv/u', '~'],
        ['/srv/u/repo', '<repository>'],
      ]),
    ).toBe('run npm ci in <repository>. Home is ~.\n~/repo.git');
  });

  it('redacts a path only where it begins at a path boundary, never as the tail of a longer path (G7-29)', () => {
    const pairs: [string, string][] = [
      ['/work/fae', '.'],
      ['/root', '~'],
    ];
    // other directories whose names end with the same names stay as they are
    expect(redact('see /mnt/work/fae/x and /work/fae/y', pairs)).toBe('see /mnt/work/fae/x and ./y');
    expect(redact('src/root/x and /srv/chroot/root/y, /root/.npm', pairs)).toBe('src/root/x and /srv/chroot/root/y, ~/.npm');
    // what may come before a path, as BEFORE in src/core/paths.ts
    expect(redact("cwd=/work/fae/x (/root/a) [/root/b] '/root/c' `/root/d` </root/e> {/root/f} a|/root/g;/root/h,/root/i:/root/j", pairs)).toBe(
      "cwd=./x (~/a) [~/b] '~/c' `~/d` <~/e> {~/f} a|~/g;~/h,~/i:~/j",
    );
    expect(redact('at file:///work/fae/x.ts:1:2\n/root/y\r\n\t/root/z', pairs)).toBe('at file://./x.ts:1:2\n~/y\r\n\t~/z');
    // and what tool output and the JSON report put right before a path: a colour code, a JSON escape
    expect(redact(' RUN  v5 \x1b[90m/work/fae/tests\x1b[39m', pairs)).toBe(' RUN  v5 \x1b[90m./tests\x1b[39m');
    expect(redact(JSON.stringify({ out: 'a\n/work/fae/x\t/root/y\r/root/z', colour: '\x1b[2m/root/w' }), pairs)).toBe(JSON.stringify({ out: 'a\n./x\t~/y\r~/z', colour: '\x1b[2m~/w' }));
  });

  it('redacts a path that ends a sentence in the JSON report: before the closing quote or a JSON escape (G7-33)', () => {
    const pairs: [string, string][] = [
      ['/work/fae', '.'],
      ['/root', '~'],
    ];
    // verify.mjs redacts the report after JSON.stringify, where the full stop of a sentence is followed by the quote that
    // ends the string, or by an escape (\n, \") instead of a real line break or quote
    const record = { message: 'npm ci failed in /work/fae.', lines: 'Home is /root.\nnext', quoted: 'said "in /work/fae." then', ext: '/work/fae.bak and /root.d' };
    const want = { message: 'npm ci failed in ..', lines: 'Home is ~.\nnext', quoted: 'said "in .." then', ext: '/work/fae.bak and /root.d' };
    expect(redact(JSON.stringify(record), pairs)).toBe(JSON.stringify(want));
    expect(redact(JSON.stringify(record, null, 2), pairs)).toBe(JSON.stringify(want, null, 2));
    // the same text before JSON.stringify, as verify.mjs redacts a step's reason and output
    expect(Object.values(record).map((t) => redact(t, pairs))).toEqual(Object.values(want));
  });

  it('reads a GitHub repository only from a remote whose host is github.com (G7-35)', () => {
    // the user and token are put in by variables, so tests/repo-hygiene.test.ts sees no e-mail-shaped text
    const user = 'git';
    const token = 'token';
    expect(githubRepo('https://example.com/github.com/acme/tool')).toBeNull();
    expect(githubRepo('https://notgithub.com/acme/tool')).toBeNull();
    expect(githubRepo('https://gitlab.com/group/github.com/acme/tool.git')).toBeNull();
    expect(githubRepo(`${user}@notgithub.com:acme/tool.git`)).toBeNull();
    // the forms a GitHub origin takes: https (with a user or a token), ssh, scp-like
    expect(githubRepo(`https://${user}:${token}@github.com/owner/repo.git`)).toBe('owner/repo');
    expect(githubRepo(`ssh://${user}@github.com/owner/repo.git`)).toBe('owner/repo');
    expect(githubRepo(`${user}@github.com:owner/repo.git`)).toBe('owner/repo');
    expect(githubRepo('https://github.com/owner/repo/')).toBe('owner/repo');
  });

  it("reads a local git proxy's /git/<owner>/<name> remote only on a loopback host (G7-35)", () => {
    expect(githubRepo('http://proxy@127.0.0.1:1234/git/owner/repo')).toBe('owner/repo');
    expect(githubRepo('http://localhost:8080/git/owner/repo.git')).toBe('owner/repo');
    expect(githubRepo('http://[::1]:8080/git/owner/repo')).toBe('owner/repo');
    // another server's /git/ path is not a GitHub repository
    expect(githubRepo('https://git.example.org/git/team/project.git')).toBeNull();
    expect(githubRepo('https://example.com/git/github.com/tool')).toBeNull();
    expect(githubRepo('http://127.0.0.1.example.org/git/owner/repo')).toBeNull();
    expect(githubRepo('http://localhost.example.org:8080/git/owner/repo')).toBeNull();
  });

  it('starts where the system knows no home directory: os.homedir() throws (HOME unset, a user with no passwd entry) (G7-28)', () => {
    // verify.mjs runs with os.homedir() throwing, as Node's does then; GIT_DIR names no repository, so the run stops at
    // its first git query, after it has set up its path redaction (PATHS)
    const noHome = `data:text/javascript,${encodeURIComponent("import os from 'node:os'; os.homedir = () => { throw new Error('A system error occurred: uv_os_homedir returned ENOENT (no such file or directory)'); };")}`;
    const r = spawnSync(process.execPath, ['--import', noHome, path.join(ROOT, 'scripts/verify.mjs'), '--preflight'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: path.join(os.tmpdir(), 'fae-verify-no-repository') },
    });
    expect(r.stderr).not.toMatch(/uv_os_homedir/);
    expect(r.stderr).toMatch(/not a git checkout/);
  });

  it('the Markdown summary puts the three verdicts first and never calls Graphify passed', () => {
    const md = markdownSummary({
      tier: 'full',
      head: { short: '3ba5b56', branch: 'claude/x' },
      startedAt: '2026-12-14 21:00:00',
      durationMs: 840_000,
      machine: { cpus: 4, load1Start: 0.5, load1End: 3.25 },
      tools: { node: 'v22.23.5' },
      steps: [{ id: 'F6', title: 'vitest | all', required: true, status: 'pass', reason: '141 files', durationMs: 600_000 }],
      tests: { skipped: [{ file: 'tests/voice.test.ts', name: 'kokoro', hint: 'needs the local speech models' }] },
      verdicts: { local: { line: 'pass — 1 test skipped: tests/voice.test.ts › kokoro' }, ci: { line: 'success — run 1 (push)' }, graphify: { line: `${GRAPHIFY_NOT_CHECKED} — read the review` } },
      warnings: ['pull requests are disabled'],
      reportPath: 'output/verify/3ba5b56-20261214T210000Z.json',
    });
    const lines = md.split('\n');
    expect(lines.slice(2, 5)).toEqual([
      '- **Local:** pass — 1 test skipped: tests/voice.test.ts › kokoro',
      '- **CI for HEAD:** success — run 1 (push)',
      '- **Graphify for HEAD:** not checked by this script (agent step) — read the review',
    ]);
    expect(md).toContain('| F6 vitest \\| all | pass | yes | 10.0 min | 141 files |');
    expect(md).toContain('- tests/voice.test.ts › kokoro — needs the local speech models');
    expect(md).not.toMatch(/Graphify[^\n]*\bpass/);
  });
});
