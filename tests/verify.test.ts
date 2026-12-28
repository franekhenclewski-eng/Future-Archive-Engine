// The verification tooling (docs/TESTING.md): the quick test tier (tests/tiers.json, vitest.config.ts) and the pure
// logic of `npm run verify` (scripts/lib/verify-steps.mjs), and how it runs its commands (scripts/lib/verify-run.mjs).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  DOCS_FAST_CHECK,
  GATES,
  GIT_DELETED_FILES_ARGS,
  GIT_STATUS_ARGS,
  GIT_TREE_FILES_ARGS,
  GRAPHIFY_LEDGER,
  GRAPHIFY_NOT_CHECKED,
  READ_BY_STEPS,
  RENDER_NOT_RUN,
  STEPS,
  VITEST_ERRORS_ENV,
  VITEST_ERRORS_REPORTER,
  assessGit,
  changeSet,
  ciCandidates,
  ciNoResult,
  ciVerdict,
  classifyJob,
  endGuard,
  gatedSkips,
  gitDiffNamesArgs,
  githubRepo,
  graphifyLedgerClause,
  localVerdict,
  markdownSummary,
  nodeSatisfies,
  npmAuditStatus,
  nulFields,
  parseArgs,
  parseWorktrees,
  porcelainEntries,
  porcelainPaths,
  porcelainRecords,
  redact,
  secretScanStatus,
  signatureAuditStatus,
  skipAudit,
  stepsForTier,
  testStepStatus,
  testTierFiles,
  tierProblems,
  unfinished,
  vitestAudit,
  vitestRunArgs,
  vitestRunErrors,
  withoutReport,
  type CiRun,
  type GitState,
  type StepResult,
  type VitestRunErrors,
} from '../scripts/lib/verify-steps.mjs';
import { copyListedFiles, endRunning, fingerprints, removeScratch, run as runCommand, scratchDir } from '../scripts/lib/verify-run.mjs';

const ROOT = path.join(import.meta.dirname, '..');
/** The files scripts/verify.mjs loads: what a scratch copy of it needs. */
const VERIFY_SCRIPTS = ['scripts/verify.mjs', 'scripts/lib/verify-steps.mjs', 'scripts/lib/verify-run.mjs', 'scripts/lib/audit-signatures.mjs', 'scripts/lib/graphify-ledger.mjs'];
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

  it('FAE_TEST_TIER=quick leaves the heavy files out, heavy runs only them, anything else runs every file; an unknown tier is an error', () => {
    const every = { include: ['tests/**/*.test.ts'], exclude: [] };
    expect(testTierFiles(undefined, tiers)).toEqual(every);
    expect(testTierFiles('', tiers)).toEqual(every);
    expect(testTierFiles('full', tiers)).toEqual(every);
    expect(testTierFiles('quick', tiers)).toEqual({ ...every, exclude: Object.keys(tiers.heavy) });
    expect(testTierFiles('heavy', tiers)).toEqual({ include: Object.keys(tiers.heavy), exclude: [] });
    expect(() => testTierFiles('Quick', tiers)).toThrow(/FAE_TEST_TIER/);
  });

  // Regression (2026-12-22): run with GIT_DIR exported, as in a git hook, the `git init` of a test in its temporary
  // directory went to the repository itself and wrote core.worktree into its configuration.
  it('vitest.config.ts takes the location of the repository out of the environment the tests get', () => {
    const elsewhere = path.join(os.tmpdir(), 'fae-no-such-repository');
    const script = "import('./vitest.config.ts').then(() => console.log(JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith('GIT_')))))";
    const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: elsewhere, GIT_WORK_TREE: elsewhere, GIT_INDEX_FILE: path.join(elsewhere, 'index'), GIT_AUTHOR_NAME: 'test' },
    });
    expect(r.status, r.stderr).toBe(0);
    const left = JSON.parse(r.stdout) as string[];
    expect(left.filter((k) => ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'].includes(k))).toEqual([]);
    expect(left).toContain('GIT_AUTHOR_NAME');
  });

  it('vitest lists every file in the full tier, and the quick and the heavy tier share them out: each file in exactly one', () => {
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
    const heavy = list('heavy');
    expect(heavy.status).toBe(0);
    expect(tracked().filter((f) => /^tests\/.+\.test\.ts$/.test(f) && !full.files.includes(f))).toEqual([]);
    expect([...heavy.files].sort()).toEqual(Object.keys(tiers.heavy).sort());
    // CI runs the two parts in two jobs (static-and-unit, unit-heavy): nothing may fall between them, or run twice
    expect([...quick.files, ...heavy.files].sort()).toEqual([...full.files].sort());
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
  const step = (id: string, status: StepResult['status'], required = true, scope = 'local'): StepResult => ({ id, status, required, scope });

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
    // Regression (Graphify review of pull request 7, S11-7): a misspelled status no longer type-checks; verify.mjs is plain
    // JavaScript, so localVerdict still rejects one at run time
    // @ts-expect-error 'passed' is not a Status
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

  it('says "no test report" when the test step left none, never "no test skipped"', () => {
    // F6 blocked (no ffmpeg), timed out or wrote no readable JSON: not one test ran, and the line is pasted into a merge commit
    const blockedRun = localVerdict([step('Q2', 'pass'), step('F6', 'blocked'), step('F7', 'blocked')], null);
    expect(blockedRun).toMatchObject({ verdict: 'incomplete', exitCode: 2, line: 'incomplete — required but F6 blocked, F7 blocked; no test report (F6 blocked)' });
    expect(localVerdict([step('Q2', 'pass'), step('F6', 'fail'), step('F7', 'blocked')], null).line).toBe('fail — failed: F6; required but F7 blocked; no test report (F6 fail)');
    for (const status of ['blocked', 'fail', 'skipped', 'not-run'] as const) expect(localVerdict([step('F6', status)], null).line, status).not.toMatch(/no test skipped/);
    // with a report the line is as before, and a tier without a test step says nothing about tests
    expect(localVerdict([step('F6', 'pass')], []).line).toBe('pass — no test skipped');
    expect(localVerdict([step('P1', 'pass'), step('E1', 'pass')], null).line).toBe('pass — every required step passed');
  });

  it('a run that could not write its report is incomplete when it would have passed; a failure stays a failure', () => {
    const pass = localVerdict([step('Q2', 'pass')], null);
    expect(withoutReport(pass, null)).toBe(pass);
    expect(withoutReport(pass, 'cannot create output/verify (ENOTDIR)')).toEqual({
      verdict: 'incomplete',
      exitCode: 2,
      line: 'incomplete — every required step passed; the report was not written (cannot create output/verify (ENOTDIR))',
    });
    const failed = localVerdict([step('Q2', 'fail')], null);
    expect(withoutReport(failed, 'cannot write (ENOSPC)')).toEqual({ verdict: 'fail', exitCode: 1, line: 'fail — failed: Q2; the report was not written (cannot write (ENOSPC))' });
    const open = localVerdict([step('F10', 'skipped')], null);
    expect(withoutReport(open, 'cannot write (ENOSPC)')).toMatchObject({
      verdict: 'incomplete',
      exitCode: 2,
      line: 'incomplete — required but F10 skipped; the report was not written (cannot write (ENOSPC))',
    });
  });

  it('the Graphify verdict is never a pass', () => {
    expect(GRAPHIFY_NOT_CHECKED).toBe('not checked by this script (agent step)');
    expect(GRAPHIFY_NOT_CHECKED).not.toMatch(/\bpass/);
  });

  it('P3 and the Graphify verdict name what the ledger records for the commit, from its text alone, never a pass', () => {
    const ledger = fs.readFileSync(path.join(ROOT, GRAPHIFY_LEDGER), 'utf8');
    const open = String.raw`open claims \d+ \(high-risk \d+, severity unknown \d+\)`;
    // a recorded review: review 3 of pull request 18 looked only at what changed since review 2, so it is partial
    expect(graphifyLedgerClause(ledger, '1e26298aa271e3bfd2815c38f28ed3f4a30e53a6')).toMatch(
      new RegExp(String.raw`^ledger: review of \x601e26298\x60 recorded \(pull request 18, review 3; coverage partial; 2 findings\); ${open}$`),
    );
    // negative control: a commit with no review recorded is named as such, never as reviewed
    expect(graphifyLedgerClause(ledger, '0000000')).toMatch(new RegExp(String.raw`^ledger: no review of \x600000000\x60 recorded; ${open}$`));
    expect(graphifyLedgerClause('', 'abcdef0')).toBe('ledger: no review of `abcdef0` recorded; open claims 0 (high-risk 0, severity unknown 0)');
    // a ledger that cannot be read, or a value the parser refuses, says so instead of ending verify
    expect(graphifyLedgerClause(null, '0000000')).toBe(`ledger: ${GRAPHIFY_LEDGER} could not be read`);
    expect(graphifyLedgerClause(ledger, 'HEAD')).toMatch(/^ledger: not read \(.*not a SHA/);
    for (const c of [graphifyLedgerClause(ledger, '1e26298'), graphifyLedgerClause(ledger, '0000000'), graphifyLedgerClause(null, '0000000')]) {
      expect(c).not.toMatch(/\bpass|complete\b/i);
      const md = markdownSummary({
        tier: 'preflight',
        head: { short: '1e26298', branch: null },
        startedAt: '2026-12-20 18:00:00',
        durationMs: 1000,
        machine: { cpus: 4, load1Start: 0, load1End: 0 },
        tools: {},
        steps: [{ id: 'P3', title: 'Graphify review for the HEAD commit (agent step)', required: false, status: 'not-run', reason: `agent step; ${c}`, durationMs: 0 }],
        tests: null,
        verdicts: { local: { line: 'pass' }, ci: { line: 'not checked' }, graphify: { line: `${GRAPHIFY_NOT_CHECKED} — read the review; ${c}` } },
        warnings: [],
        reportPath: 'output/verify/x.json',
      });
      expect(md).not.toMatch(/Graphify[^\n]*\bpass/);
    }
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
  const green = [job('static-and-unit', 'success'), job('unit-heavy', 'success'), job('integration-render', 'success'), job('secret-scan', 'success'), job('draft-film', 'skipped', 0)];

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
    expect(v.line).toBe('success — run 49396483534 (push): static-and-unit success, unit-heavy success, integration-render success, secret-scan success, draft-film skipped (not required)');
    // each run's jobs are keyed by job name, not the API's array: F12 reads `runs[i].jobs['secret-scan']`
    expect(v.runs[0].jobs['secret-scan']).toBe('success');
    expect(ciVerdict([run(1, 'push', green.slice(0, 3))]).verdict).toBe('incomplete'); // secret-scan missing
    expect(
      ciVerdict([
        run(
          1,
          'push',
          green.filter((j) => j.name !== 'unit-heavy'),
        ),
      ]).verdict,
    ).toBe('incomplete');
    expect(ciVerdict([run(1, 'push', [job('unit-heavy', 'failure'), ...green.filter((j) => j.name !== 'unit-heavy')])]).verdict).toBe('failure');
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

  it('prefers the run of the current branch, and a run in which no required job ran never hides one with a result', () => {
    // the same commit on two branches: ci.yml cancels a branch's run when that branch is pushed again
    const cancelled = [job('static-and-unit', 'cancelled', 0), job('integration-render', 'skipped', 0), job('secret-scan', 'cancelled', 0), job('draft-film', 'skipped', 0)];
    const at = (id: number, time: string, head_branch: string, jobs: CiRun['jobs'], event = 'push') => run(id, event, jobs, { created_at: `2026-12-14T${time}:00Z`, head_branch });
    const greenOnBranch = at(1, '10:00', 'claude/x', green);
    const cancelledOnMain = at(2, '10:05', 'main', cancelled);
    const v = ciVerdict([greenOnBranch, cancelledOnMain], 'claude/x');
    expect(v.verdict).toBe('success');
    expect(v.runs.map((r) => r.id)).toEqual([1]);
    // the other way round: this branch's run was cancelled and the commit's run on main is green
    expect(ciVerdict([at(1, '10:00', 'main', green), at(2, '10:05', 'claude/x', cancelled)], 'claude/x')).toMatchObject({ verdict: 'success', runs: [{ id: 1 }] });
    // on a detached HEAD no branch is preferred; the cancelled run is still passed over
    expect(ciVerdict([greenOnBranch, cancelledOnMain]).verdict).toBe('success');
    expect(ciVerdict([greenOnBranch, cancelledOnMain], null).verdict).toBe('success');
    // this branch's run decides when it has a result, also against a newer run of another branch
    const failed = [job('static-and-unit', 'failure'), job('integration-render', 'skipped', 0), job('secret-scan', 'success')];
    expect(ciVerdict([at(1, '10:00', 'claude/x', failed), at(2, '10:05', 'main', green)], 'claude/x')).toMatchObject({ verdict: 'failure', runs: [{ id: 1 }] });
    expect(ciVerdict([at(1, '10:00', 'claude/x', failed), at(2, '10:05', 'main', green)], 'main')).toMatchObject({ verdict: 'success', runs: [{ id: 2 }] });
    // each event keeps its own run
    expect(ciVerdict([greenOnBranch, cancelledOnMain, at(3, '10:06', 'claude/x', failed, 'pull_request')], 'claude/x')).toMatchObject({ verdict: 'failure', runs: [{ id: 3 }, { id: 1 }] });
    // negative controls: a cancelled run alone is still incomplete, and so is the newest run when only part of it was cancelled
    expect(ciVerdict([cancelledOnMain], 'claude/x')).toMatchObject({ verdict: 'incomplete', runs: [{ id: 2 }] });
    const partly = [job('static-and-unit', 'success'), job('integration-render', 'cancelled'), job('secret-scan', 'success')];
    expect(ciVerdict([greenOnBranch, at(4, '10:07', 'claude/x', partly)], 'claude/x')).toMatchObject({ verdict: 'incomplete', runs: [{ id: 4 }] });
    expect(ciNoResult(cancelledOnMain)).toBe(true);
    expect(ciNoResult(at(4, '10:07', 'claude/x', partly))).toBe(false);
    expect(ciNoResult(greenOnBranch)).toBe(false);
    expect(ciNoResult(run(5, 'push', [], { status: 'in_progress' }))).toBe(false);
    expect(ciNoResult(run(5, 'push', green.slice(0, 2)))).toBe(false); // a job missing, none cancelled: incomplete, as before
    // the order in which verify reads the jobs of the runs: per event, this branch first, newest first
    const order = ciCandidates([greenOnBranch, cancelledOnMain, at(3, '10:06', 'claude/x', failed, 'pull_request'), at(6, '10:09', 'claude/x', green), at(7, '10:09', 'claude/x', green)], 'claude/x');
    expect(order.map((pool) => pool.map((r) => r.id))).toEqual([[3], [7, 6, 1, 2]]);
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
        100: [{ name: 'static-and-unit', status: 'completed', conclusion: 'failure', steps: [{ conclusion: 'failure' }] }, ok('unit-heavy'), ok('integration-render'), ok('secret-scan')],
        200: [ok('static-and-unit'), ok('unit-heavy'), ok('integration-render'), ok('secret-scan')],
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
      const newer = '- **CI for HEAD:** success — run 200 (push): static-and-unit success, unit-heavy success, integration-render success, secret-scan success';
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

  it('a re-run that gave no result is blocked: the tests neither passed alone nor failed again', () => {
    const slow = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'failed', tests: [['dark', 'failed', TIMEOUT]] }]), root);
    const s = testStepStatus(1, slow, { exitCode: null, audit: null, unfinished: unfinished({ code: null, timedOut: true }, 'the re-run', 20) });
    expect(s).toEqual({
      status: 'blocked',
      reason: 'timed out, and the re-run alone gave no result (the re-run timed out after 20 min): tests/shot-qc.test.ts › suite › dark (timeout); 1 files, 0 passed, 1 failed, 0 skipped',
    });
    expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], []).exitCode).toBe(2);
    // a re-run that ran to its end and failed is still a failure
    expect(testStepStatus(1, slow, { exitCode: 1, audit: slow, unfinished: null }).status).toBe('fail');
  });

  // Graphify review of 46cbd1e: a run with no exit code came out as a plain fail ("vitest exit null with no failed test")
  it('a run ended by a signal (no exit code) is blocked whatever its report says, never a fail', () => {
    const green = vitestAudit(report([{ file: 'tests/a.test.ts', status: 'passed', tests: [['x', 'passed']] }]), root, { reason: 'passed', suites: [], unhandled: [] });
    const wrong = vitestAudit(report([{ file: 'tests/a.test.ts', status: 'failed', tests: [['x', 'failed', 'AssertionError: expected 1 to be 2']] }]), root);
    for (const audit of [green, wrong, null]) {
      const s = testStepStatus(null, audit);
      expect(s).toEqual({ status: 'blocked', reason: 'vitest was ended by a signal before it finished (no exit code)' });
      expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], []).verdict).toBe('incomplete');
    }
    // with an exit code of its own, the same reports are judged as before
    expect(testStepStatus(1, green).status).toBe('fail');
    expect(testStepStatus(1, wrong).status).toBe('fail');
    expect(testStepStatus(0, green).status).toBe('pass');
  });

  // the same rule for the re-run: one with no exit code came out as "failed again" when the caller gave no `unfinished`
  it('a re-run ended by a signal (no exit code) is blocked although no unfinished reason was given, never a fail', () => {
    const slow = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'failed', tests: [['dark', 'failed', TIMEOUT]] }]), root);
    const clean = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'passed', tests: [['dark', 'passed']] }]), root);
    for (const rerun of [
      { exitCode: null, audit: clean },
      { exitCode: null, audit: null },
      { exitCode: null, audit: slow, unfinished: null },
    ]) {
      const s = testStepStatus(1, slow, rerun);
      expect(s).toEqual({
        status: 'blocked',
        reason:
          'timed out, and the re-run alone gave no result (the re-run was ended by a signal before it finished): tests/shot-qc.test.ts › suite › dark (timeout); 1 files, 0 passed, 1 failed, 0 skipped',
      });
      expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], []).verdict).toBe('incomplete');
    }
    // a re-run with an exit code of its own is judged as before
    expect(testStepStatus(1, slow, { exitCode: 0, audit: clean }).status).toBe('blocked');
    expect(testStepStatus(1, slow, { exitCode: 1, audit: slow }).status).toBe('fail');
  });

  // FU-2 (a): on an outside SIGINT or SIGTERM vitest's own handler exits 128 + the signal (130, 143) and writes no JSON
  // report (vitest 5.1.2, checked with kill on a real run; a shell reports SIGHUP as 129). That came out as a fail,
  // "no JSON report (vitest exit 143)", although the run taught nothing about the code
  it('a run that an outside signal ended (exit 129, 130 or 143, no JSON report) is blocked, never a fail', () => {
    for (const [code, signal] of [
      [129, 'SIGHUP'],
      [130, 'SIGINT'],
      [143, 'SIGTERM'],
    ] as const) {
      const s = testStepStatus(code, null);
      expect(s).toEqual({ status: 'blocked', reason: `vitest was ended by ${signal} before it finished (exit ${code}, no JSON report)` });
      expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], null).verdict).toBe('incomplete');
    }
    // a report that shows a failure is a fail whatever the exit code; one that shows none is never a pass
    const wrong = vitestAudit(report([{ file: 'tests/a.test.ts', status: 'failed', tests: [['x', 'failed', 'AssertionError: expected 1 to be 2']] }]), root, {
      reason: 'failed',
      suites: [],
      unhandled: [],
    });
    const green = vitestAudit(report([{ file: 'tests/a.test.ts', status: 'passed', tests: [['x', 'passed']] }]), root, { reason: 'passed', suites: [], unhandled: [] });
    for (const code of [129, 130, 143]) {
      expect(testStepStatus(code, wrong).status).toBe('fail');
      expect(testStepStatus(code, green).status).not.toBe('pass');
    }
    // any other exit with no report stays a fail (137 is SIGKILL as a shell reports it: vitest has no handler for it)
    for (const code of [0, 1, 2, 128, 131, 137, 142, 144]) expect(testStepStatus(code, null), String(code)).toEqual({ status: 'fail', reason: `no JSON report (vitest exit ${code})` });
  });

  it('a re-run that an outside signal ended (exit 129, 130 or 143, no JSON report) is blocked, never "failed again"', () => {
    const slow = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'failed', tests: [['dark', 'failed', TIMEOUT]] }]), root);
    for (const [code, signal] of [
      [129, 'SIGHUP'],
      [130, 'SIGINT'],
      [143, 'SIGTERM'],
    ] as const) {
      // as verify.mjs builds it: unfinished() reads an exit code of its own as a result, so it gives no reason
      const s = testStepStatus(1, slow, { exitCode: code, audit: null, unfinished: unfinished({ code, signal: null }, 'the re-run', 20) });
      expect(s).toEqual({
        status: 'blocked',
        reason: `timed out, and the re-run alone gave no result (the re-run was ended by ${signal} before it finished (exit ${code}, no JSON report)): tests/shot-qc.test.ts › suite › dark (timeout); 1 files, 0 passed, 1 failed, 0 skipped`,
      });
      expect(localVerdict([{ id: 'F6', scope: 'local', required: true, ...s }], []).verdict).toBe('incomplete');
      // a re-run report that shows a failure is still "failed again"
      expect(testStepStatus(1, slow, { exitCode: code, audit: slow, unfinished: null }).status).toBe('fail');
    }
    // any other exit of the re-run with no report is a fail, as before; Graphify review of pull request 15: the reason
    // said "failed again" although that re-run gave no result to fail
    for (const code of [0, 1, 137]) {
      expect(testStepStatus(1, slow, { exitCode: code, audit: null, unfinished: null }), String(code)).toEqual({
        status: 'fail',
        reason: `timed out, and the re-run alone wrote no JSON report (vitest exit ${code}): tests/shot-qc.test.ts › suite › dark (timeout); 1 files, 0 passed, 1 failed, 0 skipped`,
      });
    }
  });

  // Graphify review of pull request 15 (87b7248): a signal that ends the re-run after it wrote a report with no failure
  // left it "failed again", and the first run "with no failed test (an unhandled error?)": neither finished
  it('a run or re-run that an outside signal ended after a report with no failure (exit 129, 130 or 143) is blocked, never a fail', () => {
    const slow = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'failed', tests: [['dark', 'failed', TIMEOUT]] }]), root);
    for (const [code, signal] of [
      [129, 'SIGHUP'],
      [130, 'SIGINT'],
      [143, 'SIGTERM'],
    ] as const) {
      const clean = vitestAudit(report([{ file: 'tests/shot-qc.test.ts', status: 'passed', tests: [['dark', 'passed']] }]), root);
      expect(testStepStatus(1, slow, { exitCode: code, audit: clean, unfinished: null })).toEqual({
        status: 'blocked',
        reason: `timed out, and the re-run alone gave no result (the re-run was ended by ${signal} after a report with no failure (exit ${code})): tests/shot-qc.test.ts › suite › dark (timeout); 1 files, 0 passed, 1 failed, 0 skipped`,
      });
      expect(testStepStatus(code, clean)).toEqual({
        status: 'blocked',
        reason: `vitest was ended by ${signal} after a report with no failure (exit ${code}): it did not finish; 1 files, 1 passed, 0 failed, 0 skipped`,
      });
    }
    // a report that shows a failure is still a fail, whatever the signal
    expect(testStepStatus(143, slow).status).toBe('fail');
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

  it('counts what the Blender-gated tests import or read outside the Cycles backend as Blender code', () => {
    const skipped = [
      { file: 'tests/cycles-blender5.test.ts', name: 'cycles adapter › renders a walking character' },
      { file: 'tests/face-corrections-blender.test.ts', name: 'face corrections' },
    ];
    // tests/cycles-blender5.test.ts imports src/core/scene-contract.ts (face-corrections through src/core/config.ts),
    // both import src/engines/character/characters.ts through src/engines/cycles/contract.ts, and cycles-blender5
    // renders the hybrid testbed's spec, which projectDir finds in testbeds/ (or in projects/ first, should one exist)
    for (const f of ['src/core/scene-contract.ts', 'src/engines/character/characters.ts', 'testbeds/testbed-hybrid-control/project.json', 'projects/testbed-hybrid-control/project.json']) {
      expect(gatedSkips(skipped, [f]), f).toEqual([{ gate: 'blender', enable: GATES[0].enable, touched: [f], tests: skipped }]);
      expect(skipAudit(skipped, [f], 'full').status, f).toBe('blocked');
    }
    // the spec is where the test reads it; the testbed's other files and another testbed's spec are not read
    expect(fs.existsSync(path.join(ROOT, 'testbeds/testbed-hybrid-control/project.json'))).toBe(true);
    for (const f of ['testbeds/testbed-hybrid-control/production.json', 'testbeds/testbed-hybrid-control/script.md', 'testbeds/testbed-production-film/project.json'])
      expect(gatedSkips(skipped, [f]), f).toEqual([]);
    // the stages and the command that character-production-blender, appearance-delete-verts and character-sequence-blender
    // run to start Blender, with the testbed and the bodies the first one generates, and the testbeds of
    // cycles-locomotion-blender
    const generation = [
      { file: 'tests/character-production-blender.test.ts', name: 'character preparation with generated bodies' },
      { file: 'tests/appearance-delete-verts.test.ts', name: 'shoes06 is dressed' },
      { file: 'tests/character-sequence-blender.test.ts', name: 'character sequence probe' },
      { file: 'tests/cycles-locomotion-blender.test.ts', name: 'locomotion 2.0.0 in Blender' },
    ];
    for (const f of [
      'src/pipeline/appearance.ts',
      'src/pipeline/body-generation.ts',
      'src/pipeline/character-production.ts',
      'src/pipeline/generated-bodies.ts',
      'src/cli/character-sequence.ts',
      'config/characters/testbed/testbed-operator-athletic.json',
      'config/characters/testbed/testbed-security-heavy.json',
      'testbeds/testbed-generated-body/project.json',
      'testbeds/testbed-tablet-grip/project.json',
      'testbeds/testbed-seated-posture/project.json',
    ]) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
      expect(gatedSkips(generation, [f]), f).toEqual([{ gate: 'blender', enable: GATES[0].enable, touched: [f], tests: generation }]);
    }
    for (const f of ['src/pipeline/runner.ts', 'src/cli/character.ts', 'testbeds/testbed-generated-body/production.json']) expect(gatedSkips(generation, [f]), f).toEqual([]);
  });

  it('counts the render configuration the Blender-gated tests read as Blender code', () => {
    const skipped = [{ file: 'tests/face-corrections-blender.test.ts', name: 'face corrections' }];
    // both tests call findBlender(loadRenderConfig(), …): config/render.json's cycles.blender is a Blender it tries, so a
    // change to it can decide whether they run; cycles-blender5 also renders with its draft profile
    expect(gatedSkips(skipped, ['config/render.json'])).toEqual([{ gate: 'blender', enable: GATES[0].enable, touched: ['config/render.json'], tests: skipped }]);
    expect(skipAudit(skipped, ['config/render.json'], 'full').status).toBe('blocked');
    // the other configuration files are not read by them
    for (const f of ['config/series.json', 'config/engines.json', 'config/render.json.bak', 'src/config/render.json']) expect(gatedSkips(skipped, [f]), f).toEqual([]);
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

describe('npm run verify: running commands (scripts/lib/verify-run.mjs)', () => {
  // has the process ended? One that only waits to be reaped (a zombie keeps its pid until its parent reads its status) has
  const ended = (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    try {
      return /^\d+ \(.*\) Z /s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    } catch {
      return false;
    }
  };
  // a command that starts a process and waits for it, as a test waits for the ffmpeg, Chromium or Blender it started
  const START_AND_WAIT = 'sleep 300 & echo $! > "$PID_FILE"; wait';
  const withStarted = async (body: (dir: string, env: Record<string, string | undefined>, started: () => number) => Promise<void>) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-run-')));
    const pidFile = path.join(dir, 'pid');
    const started = () => Number(fs.readFileSync(pidFile, 'utf8'));
    try {
      await body(dir, { ...process.env, PID_FILE: pidFile }, started);
    } finally {
      // never leave the started process behind, also when an expectation failed
      try {
        process.kill(started(), 'SIGKILL');
      } catch {
        // already gone, or never started
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('a command that runs past its limit is ended together with the processes it started', async () => {
    await withStarted(async (dir, env, started) => {
      const r = await runCommand('sh', ['-c', START_AND_WAIT], { cwd: dir, env, timeoutMs: 1500 });
      expect(r).toMatchObject({ timedOut: true, missing: false, code: null, signal: 'SIGTERM' });
      expect(r.ms).toBeGreaterThanOrEqual(1400);
      expect(r.ms).toBeLessThan(5000);
      // with a limit that signals only the command itself, the process it started ran on (for its full 300 s)
      await expect.poll(() => ended(started()), { timeout: 3000, interval: 50 }).toBe(true);
    });
  });

  it('a command that ignores SIGTERM is killed after the grace period, with what it started', async () => {
    await withStarted(async (dir, env, started) => {
      const r = await runCommand('sh', ['-c', `trap "" TERM; ${START_AND_WAIT}; sleep 300`], { cwd: dir, env, timeoutMs: 1000, graceMs: 300 });
      expect(r).toMatchObject({ timedOut: true, code: null, signal: 'SIGKILL' });
      expect(r.ms).toBeLessThan(5000);
      await expect.poll(() => ended(started()), { timeout: 3000, interval: 50 }).toBe(true);
    });
  });

  it('a command past its limit returns although a process that left its group keeps the output open', async () => {
    await withStarted(async (dir, env, started) => {
      // the command starts a process in a session of its own that inherits the output (as a daemon does), then waits:
      // the end of the group does not reach that process, and the output stays open for as long as it runs
      const leaver = [
        `const c = require('node:child_process').spawn('sleep', ['20'], { detached: true, stdio: 'inherit' });`,
        `require('node:fs').writeFileSync(process.env.PID_FILE, String(c.pid));`,
        `setInterval(() => {}, 1000);`,
      ].join(' ');
      const r = await runCommand(process.execPath, ['-e', leaver], { cwd: dir, env, timeoutMs: 1000, graceMs: 300 });
      // waiting for the output to close waited for that process: 20 s here, without end for one that never exits
      expect(r.ms).toBeLessThan(8000);
      expect(r).toMatchObject({ timedOut: true, code: null, signal: 'SIGTERM' });
      // the process that left the group is out of reach: it runs on (withStarted ends it)
      expect(ended(started())).toBe(false);
    });
  });

  // Graphify review of 46cbd1e: the output grace was only on the timeout path. With no limit, run waited for as long as
  // that process held the output (for ever, for one that never exits); with one, it waited to the end of the limit and
  // reported a command that had exited at once as timed out.
  it('a command that exits returns although a process that left its group keeps the output open, with or without a limit', async () => {
    await withStarted(async (dir, env, started) => {
      const leaver = [
        `const c = require('node:child_process').spawn('sleep', ['8'], { detached: true, stdio: 'inherit' });`,
        `require('node:fs').writeFileSync(process.env.PID_FILE, String(c.pid));`,
        `c.unref();`,
        `process.stdout.write('started\\n');`,
      ].join(' ');
      for (const timeoutMs of [undefined, 6000]) {
        const r = await runCommand(process.execPath, ['-e', leaver], { cwd: dir, env, timeoutMs, graceMs: 300 });
        expect(r.ms).toBeLessThan(5000);
        expect(r).toMatchObject({ timedOut: false, code: 0, signal: null, out: 'started\n' });
        expect(ended(started())).toBe(false);
        process.kill(started(), 'SIGKILL');
      }
    });
  });

  // Graphify review of pull request 15 (87b7248): run looked at the group only once a second, so it stopped reading up to
  // two seconds after the last process of the group was gone, not the one second it states. The group is simulated:
  // process.kill(-pgid, 0) answers "alive" for 1.5 s from run's first look at it, so neither the system's reaping of
  // orphans nor how long the command takes to exit times the test. With looks once a second (at +0, +1 s alive, +2 s
  // gone) the call returned 1.5 s after the group was gone; with looks every 100 ms it returns about 1 s after.
  it('stops reading about OUTPUT_GRACE_MS after the last process of the group is gone, not a whole poll later', async () => {
    await withStarted(async (dir, env, started) => {
      // the command leaves a process that left the group and keeps the output open, and exits
      const leaver = [
        `const c = require('node:child_process').spawn('sleep', ['8'], { detached: true, stdio: 'inherit' });`,
        `require('node:fs').writeFileSync(process.env.PID_FILE, String(c.pid));`,
        `c.unref();`,
      ].join(' ');
      const realKill = process.kill.bind(process);
      let firstLook: number | undefined;
      const ALIVE_MS = 1500;
      const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 && pid < 0) {
          firstLook ??= Date.now();
          if (Date.now() - firstLook < ALIVE_MS) return true;
        }
        return realKill(pid, signal);
      }) as typeof process.kill);
      try {
        const r = await runCommand(process.execPath, ['-e', leaver], { cwd: dir, env });
        expect(r).toMatchObject({ timedOut: false, code: 0 });
        expect(firstLook).toBeDefined();
        const after = Date.now() - (firstLook! + ALIVE_MS);
        // OUTPUT_GRACE_MS (1 s) plus at most one 100 ms look
        expect(after).toBeGreaterThanOrEqual(950);
        expect(after).toBeLessThan(1400);
      } finally {
        kill.mockRestore();
        process.kill(started(), 'SIGKILL');
      }
    });
  });

  it('a command that exits while a process of its own group holds the output waits for that process, and the limit ends it', async () => {
    await withStarted(async (dir, env, started) => {
      // that process still writes after the command has exited: all of it is read
      const r = await runCommand('sh', ['-c', '(sleep 2; echo late) & echo started'], { cwd: dir, env });
      expect(r).toMatchObject({ timedOut: false, code: 0, out: 'started\nlate\n' });
      expect(r.ms).toBeGreaterThanOrEqual(1900);
      // one that runs on past the limit is ended with the group
      const t = await runCommand('sh', ['-c', '(sleep 300; echo late) & echo $! > "$PID_FILE"; echo started'], { cwd: dir, env, timeoutMs: 1500, graceMs: 300 });
      expect(t).toMatchObject({ timedOut: true, code: 0, out: 'started\n' });
      expect(t.ms).toBeLessThan(5000);
      await expect.poll(() => ended(started()), { timeout: 3000, interval: 50 }).toBe(true);
    });
  });

  it('when verify itself ends, endRunning ends the commands that are still running', async () => {
    await withStarted(async (dir, env, started) => {
      const pending = runCommand('sh', ['-c', START_AND_WAIT], { cwd: dir, env, timeoutMs: 60_000 });
      await expect.poll(() => fs.existsSync(path.join(dir, 'pid')) && started() > 0, { timeout: 5000, interval: 20 }).toBe(true);
      endRunning();
      expect(await pending).toMatchObject({ timedOut: false, code: null, signal: 'SIGTERM' });
      await expect.poll(() => ended(started()), { timeout: 3000, interval: 50 }).toBe(true);
    });
  });

  it('a scratch directory is removed at the end of its step, and one left by a run that is gone is removed by the next', () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-scratchdir-')));
    try {
      // what a run ended with SIGKILL leaves: its copy of the tree, named after a process that is gone
      const gone = spawnSync(process.execPath, ['-e', '0']).pid;
      const left = path.join(parent, `tree-${gone}-AbCdEf`);
      fs.mkdirSync(left);
      fs.writeFileSync(path.join(left, 'draft.txt'), 'not committed\n');
      // a copy of a run that is still going (this process stands in for it), and one too old to belong to any run
      const live = path.join(parent, `tree-${process.pid}-GhIjKl`);
      const old = path.join(parent, `tree-${process.pid}-MnOpQr`);
      for (const d of [live, old]) fs.mkdirSync(d);
      fs.utimesSync(old, new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000));
      // never touched: other names
      fs.mkdirSync(path.join(parent, 'tree-notes'));
      fs.writeFileSync(path.join(parent, 'abc1234-20261218T000000Z.json'), '{}\n');

      const dir = scratchDir(parent, 'tree-');
      expect(path.basename(dir)).toMatch(new RegExp(`^tree-${process.pid}-`));
      expect(fs.readdirSync(parent).sort()).toEqual(['abc1234-20261218T000000Z.json', path.basename(live), path.basename(dir), 'tree-notes'].sort());
      fs.writeFileSync(path.join(dir, 'draft.txt'), 'not committed\n');
      removeScratch(dir);
      expect(fs.existsSync(dir)).toBe(false);
      // removeScratch() with no argument removes whatever this process still holds
      const [a, b] = [scratchDir(parent, 'tree-'), scratchDir(parent, 'tree-')];
      removeScratch();
      expect([a, b].map((d) => fs.existsSync(d))).toEqual([false, false]);
      expect(fs.existsSync(live)).toBe(true);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('removeScratch() with no argument removes every other directory when one will not go, keeps that one listed, and throws its error', () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-scratchrm-')));
    const [a, b] = [scratchDir(parent, 'tree-'), scratchDir(parent, 'tree-')];
    for (const d of [a, b]) fs.writeFileSync(path.join(d, 'draft.txt'), 'not committed\n');
    const realRm = fs.rmSync;
    // the first will not go (a mount point, an immutable file, no permission): permission bits do not stop root
    const stuck = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (p === a) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${String(p)}'`), { code: 'EBUSY' });
      return realRm(p, o);
    });
    try {
      expect(() => removeScratch()).toThrow(expect.objectContaining({ code: 'EBUSY' }));
      expect([a, b].map((d) => fs.existsSync(d))).toEqual([true, false]);
      // the one that stayed is still this process's: the next call (the one at exit) removes it
      stuck.mockRestore();
      removeScratch();
      expect(fs.existsSync(a)).toBe(false);
    } finally {
      stuck.mockRestore();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it.runIf(fs.existsSync('/proc/self/stat'))('a run still going keeps its scratch copy however old its time stamp looks after a step of the wall clock; a reused pid does not', async () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-scratchlive-')));
    // the run that owns the copy, between making it and removing it (F12 while gitleaks scans it)
    const owner = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { scratchDir } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts/lib/verify-run.mjs')).href)}; process.stdout.write(scratchDir(process.argv[1], 'tree-')); setInterval(() => {}, 60_000);`,
        parent,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const exited = new Promise((resolve) => owner.on('exit', resolve));
    try {
      let copy = '';
      owner.stdout?.setEncoding('utf8').on('data', (d: string) => (copy += d));
      await expect.poll(() => copy !== '' && fs.existsSync(copy), { timeout: 8000, interval: 20 }).toBe(true);
      fs.writeFileSync(path.join(copy, 'draft.txt'), 'not committed\n');
      // a copy whose pid another process has taken since (this one, which started at another time)
      const reused = path.join(parent, `tree-${process.pid}-1-AbCdEf`);
      fs.mkdirSync(reused);
      // another run reaches F12 after the wall clock stepped two hours forward (an NTP correction, a resumed machine)
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3600_000);
      let mine = '';
      try {
        mine = scratchDir(parent, 'tree-');
      } finally {
        clock.mockRestore();
      }
      removeScratch(mine);
      expect(fs.readFileSync(path.join(copy, 'draft.txt'), 'utf8')).toBe('not committed\n');
      expect(fs.existsSync(reused)).toBe(false);
      // once the owner is gone (SIGKILL: it removes nothing), the next run removes its copy
      owner.kill('SIGKILL');
      await exited;
      removeScratch(scratchDir(parent, 'tree-'));
      expect(fs.existsSync(copy)).toBe(false);
    } finally {
      owner.kill('SIGKILL');
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it.runIf(fs.existsSync('/proc/self/ns/pid'))('a scratch copy of another PID namespace or machine goes by its age alone, never by what its pid names here', () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-scratchns-')));
    try {
      // where a pid names a process: this boot of the kernel and this process's PID namespace
      const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const here = createHash('sha256')
        .update(`${boot}\n${fs.readlinkSync('/proc/self/ns/pid')}`)
        .digest('hex')
        .slice(0, 12);
      const there = here === 'a1b2c3d4e5f6' ? 'f6e5d4c3b2a1' : 'a1b2c3d4e5f6';
      // a pid that names no process here
      const gone = spawnSync(process.execPath, ['-e', '0']).pid;
      // the copy of a run still going in another container, or on another machine that shares the checkout (its pid
      // names no process here); one such a run left two hours ago; one of this namespace whose process is gone; and one
      // without the namespace in its name (an older verify, or where it cannot be read), judged by its pid as before
      const live = `tree-${gone}-1234-${there}-AbCdEf`;
      const old = `tree-${gone}-1234-${there}-GhIjKl`;
      const ended = `tree-${gone}-1234-${here}-MnOpQr`;
      const plain = `tree-${gone}-1234-StUvWx`;
      for (const d of [live, old, ended, plain]) fs.mkdirSync(path.join(parent, d));
      fs.utimesSync(path.join(parent, old), new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000));
      const mine = scratchDir(parent, 'tree-');
      expect(fs.readdirSync(parent).sort()).toEqual([live, path.basename(mine)].sort());
      expect(path.basename(mine)).toMatch(new RegExp(`^tree-${process.pid}-\\d+-${here}-[A-Za-z0-9]{6}$`));
      removeScratch(mine);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('an interrupted process removes its scratch copy and ends its running command (cleanUpOnExit, as verify.mjs installs it)', async () => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-interrupt-')));
    // what F12 does while gitleaks scans: a scratch copy that holds untracked content, and a command that runs on
    const script = path.join(top, 'holder.mjs');
    fs.writeFileSync(
      script,
      [
        `import fs from 'node:fs';`,
        `import path from 'node:path';`,
        `import { cleanUpOnExit, run, scratchDir } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts/lib/verify-run.mjs')).href)};`,
        `cleanUpOnExit();`,
        `const dir = scratchDir(process.argv[2], 'tree-');`,
        `fs.writeFileSync(path.join(dir, 'draft.txt'), 'not committed');`,
        `try {`,
        `  await run('sh', ['-c', 'echo $$ > "$PID_FILE"; exec sleep 300'], { env: process.env, timeoutMs: 600000 });`,
        `} finally {`,
        `  fs.writeFileSync(process.argv[2] + '/finally-ran', '');`, // a finally block does not run on process.exit
        `}`,
        '',
      ].join('\n'),
    );
    let started = 0;
    try {
      for (const [signal, code] of [
        ['SIGTERM', 143],
        ['SIGINT', 130],
        ['SIGHUP', 129],
      ] as const) {
        const parent = path.join(top, signal);
        const pidFile = path.join(top, `${signal}.pid`);
        fs.mkdirSync(parent);
        const child = spawn(process.execPath, [script, parent], { env: { ...process.env, PID_FILE: pidFile }, stdio: 'ignore' });
        const exit = new Promise<number | null>((resolve) => child.on('close', (c) => resolve(c)));
        await expect.poll(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')) > 0, { timeout: 8000, interval: 20 }).toBe(true);
        started = Number(fs.readFileSync(pidFile, 'utf8'));
        const copies = fs.readdirSync(parent);
        expect(copies).toHaveLength(1);
        expect(fs.readFileSync(path.join(parent, copies[0], 'draft.txt'), 'utf8')).toBe('not committed');
        child.kill(signal);
        expect(await exit, signal).toBe(code);
        expect(fs.readdirSync(parent), signal).toEqual([]);
        await expect.poll(() => ended(started), { timeout: 3000, interval: 50 }).toBe(true);
      }
    } finally {
      try {
        if (started) process.kill(started, 'SIGKILL');
      } catch {
        // already gone
      }
      fs.rmSync(top, { recursive: true, force: true });
    }
  });

  it('reports the exit code, the output, a missing binary and a signal; a command within its limit is left alone', async () => {
    expect(await runCommand('sh', ['-c', 'echo out; echo err >&2; exit 3'], { timeoutMs: 30_000 })).toMatchObject({
      code: 3,
      signal: null,
      missing: false,
      timedOut: false,
      stdout: 'out\n',
      out: 'out\nerr\n',
    });
    expect(await runCommand('sh', ['-c', 'cat; echo "$GREETING from $(pwd)"'], { cwd: os.tmpdir(), env: { ...process.env, GREETING: 'hello' }, timeoutMs: 30_000 })).toMatchObject({
      code: 0,
      stdout: `hello from ${fs.realpathSync(os.tmpdir())}\n`,
    });
    expect(await runCommand('fae-no-such-binary', ['--version'], { timeoutMs: 30_000 })).toMatchObject({ code: null, missing: true, timedOut: false, out: '' });
    expect(await runCommand('sh', ['-c', 'kill -KILL $$'], { timeoutMs: 30_000 })).toMatchObject({ code: null, signal: 'SIGKILL', missing: false, timedOut: false });
  });
});

describe('npm run verify: the secret scan of the tree (F12)', () => {
  it('copies every file git lists under its real name, also one git prints quoted; ignored files stay out', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-copy-test-')));
    const repo = path.join(dir, 'repo');
    const copy = path.join(dir, 'copy');
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env });
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    };
    try {
      fs.mkdirSync(repo);
      g('init', '-q', '-b', 'main');
      write('.gitignore', 'ignored/\n');
      write('src/a.ts', 'export const a = 1;\n');
      write('gone.txt', 'deleted below\n');
      g('add', '-A');
      g('commit', '-q', '-m', 'base');
      // not committed, so only the scan of the tree can see them; git prints the first three names quoted without -z
      write('notatki-ł.md', 'a token\n');
      write('a "quoted" name.txt', 'another\n');
      write('back\\slash.txt', 'and one more\n');
      write('docs/plain name.md', 'plain\n');
      write('src/a.ts', 'export const a = 2;\n');
      write('ignored/build.txt', 'never listed\n');
      fs.symlinkSync('src/a.ts', path.join(repo, 'link.ts'));
      fs.rmSync(path.join(repo, 'gone.txt'));
      const listed = nulFields(g(...GIT_TREE_FILES_ARGS));
      const deleted = nulFields(g(...GIT_DELETED_FILES_ARGS));
      expect(listed).toEqual(expect.arrayContaining(['notatki-ł.md', 'a "quoted" name.txt', 'back\\slash.txt', 'docs/plain name.md', 'src/a.ts', 'gone.txt', 'link.ts']));
      expect(deleted).toEqual(['gone.txt']);

      const r = copyListedFiles(repo, copy, listed, deleted);
      expect(r.unreadable).toEqual([]);
      expect(r.copied.sort()).toEqual(['.gitignore', 'a "quoted" name.txt', 'back\\slash.txt', 'docs/plain name.md', 'notatki-ł.md', 'src/a.ts']);
      expect(fs.readFileSync(path.join(copy, 'notatki-ł.md'), 'utf8')).toBe('a token\n');
      expect(fs.readFileSync(path.join(copy, 'a "quoted" name.txt'), 'utf8')).toBe('another\n');
      expect(fs.readFileSync(path.join(copy, 'src/a.ts'), 'utf8')).toBe('export const a = 2;\n');
      // a link and a deleted file have no content to scan; an ignored file was never listed
      for (const absent of ['link.ts', 'gone.txt', 'ignored']) expect(fs.existsSync(path.join(copy, absent)), absent).toBe(false);

      // a listed path that names no file (as a quoted name did) is reported, never passed over in silence
      const quoted = execFileSync('git', ['-c', 'core.quotePath=true', 'ls-files', '-o', '--exclude-standard'], { cwd: repo, encoding: 'utf8', env }).split('\n').filter(Boolean);
      expect(quoted).toContain('"notatki-\\305\\202.md"');
      const lossy = copyListedFiles(repo, path.join(dir, 'copy2'), quoted);
      expect(lossy.unreadable.sort()).toEqual(['"a \\"quoted\\" name.txt"', '"back\\\\slash.txt"', '"notatki-\\305\\202.md"']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is "no leaks found" only when both scans are clean and every listed file was read', () => {
    expect(secretScanStatus({ history: 0, tree: 0, unreadable: [], detail: '' })).toEqual({ status: 'pass', reason: 'history and tree: no leaks found' });
    const partial = secretScanStatus({ history: 0, tree: 0, unreadable: ['a.md', 'b.md', 'c.md', 'd.md'], detail: '' });
    expect(partial.status).toBe('blocked');
    expect(partial.reason).toMatch(/could not read 4 listed file\(s\) \(a\.md, b\.md, c\.md, …\)/);
    // a leak is a fail, also next to a file that could not be read
    expect(secretScanStatus({ history: 0, tree: 1, unreadable: ['a.md'], detail: 'leaks found: 1' })).toEqual({ status: 'fail', reason: 'gitleaks exit 0 (history) / 1 (tree): leaks found: 1' });
    expect(secretScanStatus({ history: 1, tree: 0, unreadable: [], detail: 'leaks found: 2' }).status).toBe('fail');
    // a leak in the history is a fail also when the tree could not be scanned at all
    const noTree = ['the tree was not scanned: its copy could not be made under output/verify (ENOSPC)'];
    expect(secretScanStatus({ history: 1, tree: null, unreadable: [], detail: 'leaks found: 2', unfinished: noTree }).status).toBe('fail');
    expect(secretScanStatus({ history: 0, tree: null, unreadable: [], detail: '', unfinished: noTree })).toEqual({ status: 'blocked', reason: `${noTree[0]}: no leak found in what was scanned` });
  });

  /**
   * F12 as scripts/verify.mjs runs it, in a scratch repository with this checkout's verify scripts, in the full tier:
   * every other step fails or is blocked there at once (no package.json, no node_modules, no origin). gitleaks is a
   * stand-in ($GITLEAKS): `dir` runs `hook` with the copy of the tree as $1 (what happens while gitleaks scans it), then
   * reports a leak (exit 1) when `leak` is set and none (exit 0) otherwise. `preload`: a module that runs first in
   * verify's process (node --import). Gives F12's record from the report and the copies left once verify has exited.
   */
  const f12InScratch = <T>(body: (f12: (o?: { hook?: string; leak?: boolean; preload?: string }) => { status: string; reason: string; left: string[] }) => T): T => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-f12-')));
    const dir = path.join(top, 'repo');
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GITLEAKS: path.join(top, 'gitleaks'),
      // the npm steps fail at once there: no debug log of theirs in the home directory, no update check
      npm_config_logs_max: '0',
      npm_config_update_notifier: 'false',
    };
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    try {
      fs.writeFileSync(
        env.GITLEAKS,
        [
          '#!/bin/sh',
          'case "$1" in',
          '  version) echo "8.30.1-test" ;;',
          '  git) echo "no leaks found" ;;',
          '  dir) for a; do copy=$a; done; sh -c "$GL_DIR_HOOK" hook "$copy"',
          '    if [ -n "$GL_DIR_LEAK" ]; then echo "leaks found: 1"; exit 1; fi; echo "no leaks found" ;;',
          '  *) exit 2 ;;',
          'esac',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      for (const f of VERIFY_SCRIPTS) write(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
      write('.gitignore', 'output/\n');
      write('.gitleaks.toml', '[extend]\nuseDefault = true\n');
      write('src/a.ts', 'export const a = 1;\n');
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
      execFileSync('git', ['add', '-A'], { cwd: dir, env });
      execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: dir, env });
      // not committed: only the scan of the tree (the copy) can see it
      write('notes/draft.txt', 'not committed\n');
      const outDir = path.join(dir, 'output', 'verify');
      return body(({ hook = '', leak = false, preload } = {}) => {
        fs.rmSync(path.join(dir, 'output'), { recursive: true, force: true });
        const r = spawnSync(process.execPath, [...(preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`] : []), 'scripts/verify.mjs', '--no-fetch'], {
          cwd: dir,
          env: { ...env, GL_DIR_HOOK: hook, GL_DIR_LEAK: leak ? '1' : '' },
          encoding: 'utf8',
          timeout: 120_000,
        });
        const report = fs.readdirSync(outDir).find((f) => /^[0-9a-f]+-\d{8}T\d{6}Z\.json$/.test(f));
        expect(report, String(r.stderr)).toBeDefined();
        const f12 = JSON.parse(fs.readFileSync(path.join(outDir, String(report)), 'utf8')).steps.find((s: { id: string }) => s.id === 'F12');
        return { status: f12.status, reason: f12.reason, left: fs.readdirSync(outDir).filter((f) => f.startsWith('tree-')) };
      });
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }
  };

  it('F12: a copy of the tree that cannot be removed after the scan never replaces its result: a leak is a fail, no leak is not a pass', () => {
    // the first removal of the copy fails (a mount point, an immutable file, no permission); the one at exit works
    const stuck = [
      `import fs from 'node:fs';`,
      `const rm = fs.rmSync;`,
      `let once = false;`,
      `fs.rmSync = (p, o) => {`,
      `  if (!once && /[\\\\/]tree-[^\\\\/]+$/.test(String(p))) {`,
      `    once = true;`,
      `    throw Object.assign(new Error('EBUSY: resource busy or locked, rmdir ' + p), { code: 'EBUSY' });`,
      `  }`,
      `  return rm(p, o);`,
      `};`,
    ].join('\n');
    f12InScratch((f12) => {
      expect(f12()).toEqual({ status: 'pass', reason: 'history and tree: no leaks found', left: [] });
      // the error replaced F12's result: "blocked: verify.mjs error", which the full tier, where F12 is not required, passed over
      const leak = f12({ leak: true, preload: stuck });
      expect(leak.status).toBe('fail');
      expect(leak.reason).toMatch(/^gitleaks exit 0 \(history\) \/ 1 \(tree\)/);
      // the copy stayed listed, and the exit handler removed it
      expect(leak.left).toEqual([]);
      const clean = f12({ preload: stuck });
      expect(clean.status).toBe('blocked');
      expect(clean.reason).toMatch(/the copy of the tree could not be removed \(EBUSY\)/);
      expect(clean.reason).not.toContain('verify.mjs error');
      expect(clean.left).toEqual([]);
    });
  });

  it('F12: a copy of the tree removed while the step runs (by another run) is never reported as clean', () => {
    f12InScratch((f12) => {
      // while gitleaks scans: gitleaks dir reports "no leaks found" for a path that is gone
      const scan = f12({ hook: 'rm -rf "$1"' });
      expect(scan.status).toBe('blocked');
      expect(scan.reason).toMatch(/the copy of the tree lost \d+ of its \d+ file\(s\) while the step ran \(another run removed it\?\)/);
      // while the files are copied: copyListedFiles makes the directory again for the files after the removal
      const midCopy = [
        `import fs from 'node:fs';`,
        `const copy = fs.copyFileSync;`,
        `let once = false;`,
        `fs.copyFileSync = (src, dest, ...rest) => {`,
        `  copy(src, dest, ...rest);`,
        `  const m = /^(.*[\\\\/]tree-[^\\\\/]+)[\\\\/]/.exec(String(dest));`,
        `  if (m && !once) {`,
        `    once = true;`,
        `    fs.rmSync(m[1], { recursive: true, force: true });`,
        `  }`,
        `};`,
      ].join('\n');
      const copied = f12({ preload: midCopy });
      expect(copied.status).toBe('blocked');
      expect(copied.reason).toMatch(/the copy of the tree lost 1 of its \d+ file\(s\) while the step ran/);
      // a leak found in what was left is a fail all the same
      expect(f12({ hook: 'rm -rf "$1"', leak: true }).status).toBe('fail');
    });
  });
});

describe('npm run verify: the script in a scratch repository (--preflight)', () => {
  const GIT_ENV = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  // gh as P2 calls it: `gh --version`, then `gh api …`. The first query runs $GH_HOOK (something that happens while
  // verify runs) and every query fails, so the CI verdict is "not checked"
  const GH_STUB =
    '#!/bin/sh\n[ "$1" = "--version" ] && { echo "gh version 0.0.0-test"; exit 0; }\nif [ -n "$GH_HOOK" ] && [ ! -e "$GH_ONCE" ]; then : > "$GH_ONCE"; sh -c "$GH_HOOK"; fi\necho "no network in this test" >&2\nexit 1\n';

  /** A git repository with this checkout's verify scripts and one commit; `output/` is ignored, as here. */
  const scratch = <T>(
    body: (repo: { dir: string; git: (...args: string[]) => string; write: (file: string, text: string) => void; verify: (hook?: string) => ReturnType<typeof spawnSync> }) => T,
  ): T => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-scratch-')));
    const dir = path.join(top, 'repo');
    const env = { ...process.env, ...GIT_ENV, PATH: `${path.join(top, 'bin')}${path.delimiter}${process.env.PATH}`, GH_ONCE: path.join(top, 'gh-once') };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env });
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    const verify = (hook = '') => {
      fs.rmSync(env.GH_ONCE, { force: true });
      return spawnSync(process.execPath, ['scripts/verify.mjs', '--preflight', '--no-fetch'], { cwd: dir, env: { ...env, GH_HOOK: hook }, encoding: 'utf8', timeout: 60_000 });
    };
    try {
      fs.mkdirSync(path.join(top, 'bin'));
      fs.writeFileSync(path.join(top, 'bin', 'gh'), GH_STUB, { mode: 0o755 });
      for (const f of VERIFY_SCRIPTS) write(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
      write('.gitignore', 'output/\n');
      write('src/a.ts', 'export const a = 1;\n');
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', 'https://github.com/example/scratch.git');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      return body({ dir, git, write, verify });
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }
  };
  const e1 = (stdout: string) => stdout.split('\n').find((l) => l.startsWith('| E1 ')) ?? '';

  it('E1 fails when a commit is made, or a changed or untracked file is rewritten, while verify runs', () => {
    scratch(({ git, write, verify }) => {
      // nothing happens meanwhile: pass, exit 0
      const quiet = verify();
      expect(quiet.status, String(quiet.stderr)).toBe(0);
      expect(e1(String(quiet.stdout))).toMatch(/\| pass \| yes \|.*HEAD and git status --porcelain unchanged \(0 entries\)/);
      // the Graphify line names what the ledger records, here that it could not be read: never a pass
      expect(String(quiet.stdout)).toMatch(/\*\*Graphify for HEAD:\*\* .*; ledger: docs\/reviews\/GRAPHIFY_LEDGER\.md could not be read/);

      // a commit meanwhile: the tree is clean at both ends, but the steps ran on two commits
      const before = git('rev-parse', '--short=7', 'HEAD').trim();
      const committed = verify('echo "export const a = 2;" > src/a.ts && git commit -q -a -m meanwhile');
      const after = git('rev-parse', '--short=7', 'HEAD').trim();
      expect(after).not.toBe(before);
      expect(e1(String(committed.stdout))).toContain(`| **FAIL** | yes |`);
      expect(e1(String(committed.stdout))).toContain(`HEAD moved from ${before} to ${after} while verification ran`);
      expect(committed.status).toBe(1);

      // a modified file, an untracked file and an untracked directory at the start; meanwhile each gets other content
      write('src/a.ts', 'export const a = 3;\n');
      write('notes.txt', 'first\n');
      write('scratch/old.txt', 'kept\n');
      const rewritten = verify('echo "export const a = 4;" > src/a.ts && echo second > notes.txt && echo new > scratch/new.txt');
      expect(e1(String(rewritten.stdout))).toContain('| **FAIL** | yes |');
      expect(e1(String(rewritten.stdout))).toContain('verification modified the working tree: other content in notes.txt, scratch/new.txt, src/a.ts');
      expect(rewritten.status).toBe(1);

      // the same start, nothing touched: E1 passes (P1 still blocks on the uncommitted change: incomplete, exit 2)
      const untouched = verify();
      expect(e1(String(untouched.stdout))).toMatch(/\| pass \| yes \|.*unchanged \(3 entries\); the content of its 4 changed or untracked file\(s\)/);
      expect(untouched.status).toBe(2);
    });
  });

  it('exits 2, never 1, when it cannot verify or cannot write its report; the summary is printed all the same', () => {
    // outside any git checkout: nothing can be verified
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-nogit-')));
    try {
      for (const f of VERIFY_SCRIPTS) {
        fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, f), path.join(top, f));
      }
      const r = spawnSync(process.execPath, ['scripts/verify.mjs', '--preflight', '--no-fetch'], {
        cwd: top,
        env: { ...process.env, ...GIT_ENV, GIT_CEILING_DIRECTORIES: path.dirname(top) },
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(r.stderr).toContain('not a git checkout');
      expect(r.status).toBe(2);
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }

    // a file where the report directory would go: every step passes, the report cannot be written
    scratch(({ dir, write, verify }) => {
      write('output', 'in the way\n');
      const r = verify();
      const stdout = String(r.stdout);
      expect(stdout).toContain('### Verification of ');
      expect(stdout).toContain('- **Local:** incomplete — every required step passed; the report was not written (cannot create output/verify (ENOTDIR))');
      expect(stdout).toContain('Full record: not written: cannot create output/verify (ENOTDIR)');
      expect(e1(stdout)).toContain('| pass | yes |');
      expect(String(r.stderr)).toContain('cannot create output/verify (ENOTDIR)');
      expect(String(r.stderr)).not.toMatch(/^\s+at /m); // no stack trace of an uncaught error
      expect(r.status).toBe(2);
      expect(fs.statSync(path.join(dir, 'output')).isFile()).toBe(true);
    });

    // the usage error keeps its own code
    expect(spawnSync(process.execPath, [path.join(ROOT, 'scripts/verify.mjs'), '--no-such-option'], { encoding: 'utf8', timeout: 60_000 }).status).toBe(64);
  });

  it('redacts the home directory of the user database when HOME is empty or the filesystem root', () => {
    // os.homedir() returns HOME as it is ('', '/', '//'); the user database's home directory is stubbed, so the test
    // knows it. The origin remote is a missing directory in it, so P1's warning names it (git fetch fails).
    const home = '/srv/fae-verify-home';
    const userInfo = `data:text/javascript,${encodeURIComponent(`import os from 'node:os'; const info = os.userInfo; os.userInfo = (o) => ({ ...info(o), homedir: '${home}' });`)}`;
    scratch(({ dir, git }) => {
      git('remote', 'set-url', 'origin', `${home}/missing-origin`);
      const warning = (HOME: string) => {
        fs.rmSync(path.join(dir, 'output'), { recursive: true, force: true });
        const r = spawnSync(process.execPath, ['--import', userInfo, 'scripts/verify.mjs', '--preflight'], { cwd: dir, env: { ...process.env, ...GIT_ENV, HOME }, encoding: 'utf8', timeout: 60_000 });
        const reports = fs.readdirSync(path.join(dir, 'output/verify')).filter((f) => /^[0-9a-f]{7}-.*\.(json|md)$/.test(f));
        expect(reports.length, HOME).toBe(2);
        for (const f of reports) expect(fs.readFileSync(path.join(dir, 'output/verify', f), 'utf8'), `${HOME}: ${f}`).not.toContain(home);
        expect(String(r.stdout), HOME).not.toContain(home);
        return String(r.stdout)
          .split('\n')
          .find((l) => l.startsWith('- git fetch failed'));
      };
      const usual = warning(home);
      expect(usual).toContain("'~/missing-origin'");
      // '' or '/' as HOME left the user's home directory in the report; '//' put `~` at every path boundary
      for (const HOME of ['', '/', '//']) expect(warning(HOME), JSON.stringify(HOME)).toBe(usual);
    });
  });

  // FU-2 (b): F6 deleted the first run's report before that run, but not the re-run's (<base>.vitest.rerun.json): a
  // re-run that wrote no report was judged by a file another run had left there
  it('F6 (--quick): a re-run report left from another run never stands in for a re-run that wrote none', () => {
    scratch(({ dir, git, write }) => {
      // --quick runs Q0, Q2, Q3, F6, F7 and E1: npm and ffmpeg (with the filters Q0 checks) are stubs, vitest a fake
      const bin = path.join(path.dirname(dir), 'bin');
      fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\necho 0.0.0-test\n', { mode: 0o755 });
      const filters = ['subtitles', 'flite', 'rubberband', 'xfade', 'ebur128', 'blackdetect', 'signalstats', 'atempo'].map((f) => `echo " ... ${f} A->A stub"`).join('; ');
      const ffmpeg = ['#!/bin/sh', `case "$2" in -filters) ${filters};; -encoders) echo " V..... libx264 stub";; esac`, '[ "$1" = "-version" ] && echo "ffmpeg version 0.0-test"', 'exit 0', ''];
      fs.writeFileSync(path.join(bin, 'ffmpeg'), ffmpeg.join('\n'), { mode: 0o755 });
      // the first run: one test timed out, so F6 re-runs it alone. That run also leaves what another run may have left
      // at the re-run's path (a re-run in which the test passed); the re-run itself exits 0 and writes no report
      write(
        'node_modules/vitest/vitest.mjs',
        [
          "import fs from 'node:fs';",
          "const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);",
          'const report = (status, failure) => JSON.stringify({ testResults: [{ name: `${process.cwd()}/tests/slow.test.ts`, status, assertionResults: [{ ancestorTitles: [], title: "slow", status, failureMessages: failure ? [failure] : [] }] }] });',
          "if (out.endsWith('.rerun.json')) process.exit(0);",
          "fs.writeFileSync(out, report('failed', 'Error: Test timed out in 60000ms.'));",
          "fs.writeFileSync(process.env.FAE_VITEST_ERRORS_FILE, JSON.stringify({ reason: 'failed', suites: [], unhandled: [] }));",
          "fs.writeFileSync(out.replace(/\\.json$/, '.rerun.json'), report('passed'));",
          'process.exit(1);',
          '',
        ].join('\n'),
      );
      write('node_modules/vitest/package.json', '{ "version": "0.0.0-test" }\n');
      write('package.json', '{ "engines": { "node": ">=18" } }\n');
      write('.gitignore', 'output/\nnode_modules/\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'package');
      const r = spawnSync(process.execPath, ['scripts/verify.mjs', '--quick'], {
        cwd: dir,
        env: { ...process.env, ...GIT_ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
        encoding: 'utf8',
        timeout: 90_000,
      });
      const f6 = String(r.stdout)
        .split('\n')
        .find((l) => l.startsWith('| F6 '));
      // the re-run wrote no report and exited 0, which is not a pass alone; the stale report had made it
      // "timeout-under-load" (blocked: "passed when re-run alone"), exit 2
      expect(f6, String(r.stderr)).toContain('| **FAIL** | yes |');
      expect(f6).toContain('timed out, and the re-run alone wrote no JSON report (vitest exit 0): tests/slow.test.ts › slow (timeout)');
      expect(r.status).toBe(1);
      const left = fs.readdirSync(path.join(dir, 'output/verify'));
      expect(left.filter((f) => f.endsWith('.vitest.json'))).toHaveLength(1);
      expect(left.filter((f) => f.endsWith('.rerun.json'))).toEqual([]);
    });
  }, 120_000);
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

  it('an untracked file that the steps read blocks P1: the steps would pass on code that HEAD does not contain', () => {
    // a commit imports ./helper.js and src/helper.ts was never added: typecheck passes here and fails on a clean clone
    const helper = assessGit(state({ porcelain: ['?? src/helper.ts'] }));
    expect(helper.status).toBe('blocked');
    expect(helper.reason).toBe(
      'untracked files that the steps read (1: src/helper.ts): commit first, the verdict must describe HEAD; claude/x; 0 ahead / 0 behind origin/claude/x; 3 ahead / 0 behind origin/main',
    );
    expect(helper.warnings).toEqual([]);
    for (const p of ['tests/new.test.ts', 'tests/fixtures/', 'scripts/lib/x.mjs', 'config/x.json', 'poc/x.py', 'projects/archive-009/', 'testbeds/t/project.json', 'assets/fonts/x.ttf'])
      expect(assessGit(state({ porcelain: [`?? ${p}`] })).status, p).toBe('blocked');
    for (const p of ['vitest.workspace.ts', 'tsconfig.build.json', '.prettierrc.json', 'eslint.config.mjs']) expect(READ_BY_STEPS.test(p), p).toBe(true);
    // with a tracked change too, the reason names both
    expect(assessGit(state({ porcelain: [' M src/a.ts', '?? src/helper.ts', '?? notes.txt'] })).reason).toMatch(
      /^uncommitted changes to tracked files \(1\) and untracked files that the steps read \(1: src\/helper\.ts\): commit first/,
    );
    // any other untracked file is still a warning (negative controls)
    const other = assessGit(state({ porcelain: ['?? notes.txt', '?? node_modules', '?? scratch/', '?? DRAFT.md', '?? srcs/x.ts'] }));
    expect(other.status).toBe('pass');
    expect(other.warnings).toEqual(['untracked, not ignored: notes.txt, node_modules, scratch/, DRAFT.md, srcs/x.ts']);
  });

  it('reads git paths NUL-separated: the first status column stays, a rename gives both paths, no path is quoted', () => {
    // `git status --porcelain=v1 -z`: an unstaged edit first (its line starts with a space), a staged rename (the
    // original path is a field of its own), a name with a space and one outside ASCII
    const status = ' M src/engines/cycles/blender.ts\0R  src/engines/legacy/scene.ts\0src/engines/cycles/scene.ts\0?? src/my scene.py\0?? notatki-ł.md\0';
    expect(porcelainRecords(status)).toEqual([
      { xy: ' M', path: 'src/engines/cycles/blender.ts', from: null },
      { xy: 'R ', path: 'src/engines/legacy/scene.ts', from: 'src/engines/cycles/scene.ts' },
      { xy: '??', path: 'src/my scene.py', from: null },
      { xy: '??', path: 'notatki-ł.md', from: null },
    ]);
    expect(porcelainPaths(status)).toEqual(['src/engines/cycles/blender.ts', 'src/engines/legacy/scene.ts', 'src/engines/cycles/scene.ts', 'src/my scene.py', 'notatki-ł.md']);
    expect(porcelainEntries(status)).toEqual([' M src/engines/cycles/blender.ts', '?? notatki-ł.md', '?? src/my scene.py', 'R  src/engines/cycles/scene.ts -> src/engines/legacy/scene.ts']);
    // the entries still work as assessGit reads them: the status in the first two columns, the path after them
    expect(assessGit(state({ porcelain: porcelainEntries('?? src/my scene.py\0') })).status).toBe('blocked');
    expect(nulFields('poc/scena_ł.py\0a "b".txt\0')).toEqual(['poc/scena_ł.py', 'a "b".txt']);
    expect(nulFields('')).toEqual([]);
    expect(porcelainEntries('')).toEqual([]);
    expect(changeSet('poc/scena_ł.py\0src/a.ts\0', ' M src/a.ts\0?? notes.txt\0')).toEqual(['poc/scena_ł.py', 'src/a.ts', 'notes.txt']);
  });

  it('the change set of a real repository names a moved, a non-ASCII and a spaced path, so F7 blocks on each', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-git-')));
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env });
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    // what verify's changedFiles does (scripts/verify.mjs), with the same git arguments
    const changed = () => changeSet(g(...gitDiffNamesArgs(g('merge-base', 'HEAD', 'origin/main').trim())), g(...GIT_STATUS_ARGS));
    const skippedBlender = [{ file: 'tests/cycles-blender5.test.ts', name: 'renders' }];
    const f7 = () => skipAudit(skippedBlender, changed(), 'full');
    const branchFromMain = (name: string) => g('checkout', '-q', '-f', '-B', name, 'origin/main');
    try {
      g('init', '-q', '-b', 'main');
      write('src/engines/cycles/blender.ts', 'export const blender = 1;\n');
      write('src/engines/cycles/scene.ts', 'export const scene = 1;\n');
      write('src/a.ts', 'export const a = 1;\n');
      g('add', '-A');
      g('commit', '-q', '-m', 'base');
      g('update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(changed()).toEqual([]);
      expect(f7().status).toBe('pass');

      // a commit moves a file out of the Cycles backend: with git's rename detection only the new path is listed
      branchFromMain('moved');
      fs.mkdirSync(path.join(dir, 'src/engines/legacy'));
      g('mv', 'src/engines/cycles/blender.ts', 'src/engines/legacy/blender.ts');
      g('commit', '-q', '-m', 'move');
      expect(changed().sort()).toEqual(['src/engines/cycles/blender.ts', 'src/engines/legacy/blender.ts']);
      expect(f7()).toMatchObject({ status: 'blocked', reason: expect.stringContaining('src/engines/cycles/blender.ts') });

      // a committed Python file whose name git prints quoted, with octal escapes, unless asked for NUL-separated paths
      branchFromMain('quoted');
      write('poc/scena_ł.py', 'print(1)\n');
      g('add', '-A');
      g('commit', '-q', '-m', 'scene');
      expect(changed()).toEqual(['poc/scena_ł.py']);
      expect(f7().status).toBe('blocked');

      // local changes. An unstaged edit is the first status entry, and it starts with a space
      branchFromMain('local');
      write('src/engines/cycles/scene.ts', 'export const scene = 2;\n');
      expect(g(...GIT_STATUS_ARGS).startsWith(' M ')).toBe(true);
      expect(changed()).toEqual(['src/engines/cycles/scene.ts']);
      expect(f7().status).toBe('blocked');
      // the same move, staged and not committed: the status entry is a rename with two paths
      branchFromMain('local');
      fs.mkdirSync(path.join(dir, 'src/engines/legacy'), { recursive: true });
      g('mv', 'src/engines/cycles/scene.ts', 'src/engines/legacy/scene.ts');
      expect(changed().sort()).toEqual(['src/engines/cycles/scene.ts', 'src/engines/legacy/scene.ts']);
      expect(f7().status).toBe('blocked');
      // an untracked file with a space in its name
      branchFromMain('local');
      write('src/my scene.py', 'print(2)\n');
      expect(changed()).toEqual(['src/my scene.py']);
      expect(f7().status).toBe('blocked');
      // negative control: a change outside the gated code does not block
      fs.rmSync(path.join(dir, 'src/my scene.py'));
      write('src/a.ts', 'export const a = 2;\n');
      expect(changed()).toEqual(['src/a.ts']);
      expect(f7().status).toBe('pass');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the end guard fails when the run changed the working tree', () => {
    expect(endGuard(['?? node_modules'], ['?? node_modules']).status).toBe('pass');
    const g = endGuard(['?? node_modules'], ['?? node_modules', ' M projects/archive-001-the-last-signal/production.json']);
    expect(g.status).toBe('fail');
    expect(g.reason).toBe('verification modified the working tree: now " M projects/archive-001-the-last-signal/production.json"');
    expect(endGuard([' M a.ts'], []).status).toBe('fail');
  });

  it('the end guard also fails on a moved HEAD, on other content behind an unchanged status entry and on other staged content', () => {
    const start = {
      head: 'a'.repeat(40),
      porcelain: [' M src/a.ts', '?? notes.txt', '?? scratch/'],
      index: '',
      content: { 'src/a.ts': 'sha256 1', 'notes.txt': 'sha256 2', 'scratch/': 'directory', 'scratch/old.txt': 'sha256 3' },
    };
    expect(endGuard(start, { ...start, content: { ...start.content } })).toMatchObject({
      status: 'pass',
      reason: 'HEAD and git status --porcelain unchanged (3 entries); the content of its 3 changed or untracked file(s) and the staged changes are as at the start',
    });
    // a commit made meanwhile: the tree looks the same at both ends, on another commit
    expect(endGuard(start, { ...start, head: 'b'.repeat(40), index: 'other' })).toMatchObject({
      status: 'fail',
      headMoved: true,
      reason: 'HEAD moved from aaaaaaa to bbbbbbb while verification ran: its steps did not all run on the commit this report names',
    });
    // a file that was already modified, and an untracked one, rewritten: their status entries stay as they were
    expect(endGuard(start, { ...start, content: { ...start.content, 'src/a.ts': 'sha256 9', 'notes.txt': 'sha256 8' } })).toMatchObject({
      status: 'fail',
      changed: ['notes.txt', 'src/a.ts'],
      reason: 'verification modified the working tree: other content in notes.txt, src/a.ts',
    });
    // a file written into, or removed from, an untracked directory, which git status lists as one entry
    expect(endGuard(start, { ...start, content: { ...start.content, 'scratch/new.txt': 'sha256 7' } })).toMatchObject({ status: 'fail', changed: ['scratch/new.txt'] });
    expect(endGuard(start, { ...start, content: { ...start.content, 'scratch/old.txt': 'absent' } })).toMatchObject({ status: 'fail', changed: ['scratch/old.txt'] });
    // other content staged for a file whose status letters stay
    expect(endGuard(start, { ...start, index: ':100644 100644 1111 2222 M\0src/a.ts\0' }).reason).toBe('verification modified the working tree: other staged content');
    // a file with a new status entry is named once, by that entry; a moved HEAD and a changed tree are both reported
    const both = endGuard(start, {
      ...start,
      head: 'c'.repeat(40),
      porcelain: [...start.porcelain, '?? new.txt', '?? made/'],
      content: { ...start.content, 'new.txt': 'sha256 6', 'made/x.txt': 'sha256 5' },
    });
    expect(both.reason).toBe(
      'HEAD moved from aaaaaaa to ccccccc while verification ran: its steps did not all run on the commit this report names; verification modified the working tree: now "?? new.txt"; now "?? made/"',
    );
    expect(endGuard(start, { ...start, content: Object.fromEntries(Object.keys(start.content).map((p, i) => [p, `other ${i}`])) }).reason).toMatch(
      /other content in notes\.txt, scratch\/, scratch\/old\.txt, src\/a\.ts$/,
    );
  });

  it('the end guard compares only what git told at both ends: a state it could not read is no difference', () => {
    const start = {
      head: 'a'.repeat(40),
      porcelain: [' M src/a.ts', '?? notes.txt', '?? scratch/'],
      index: '',
      content: { 'src/a.ts': 'sha256 1', 'notes.txt': 'sha256 2', 'scratch/': 'directory', 'scratch/old.txt': 'sha256 3' },
      unread: [] as string[],
    };
    // git status failed at the end: its entries are unknown there, not gone (E1 is then blocked, never a fail)
    const noStatusAtEnd = { ...start, porcelain: [], content: { ...start.content }, unread: ['git status'] };
    expect(endGuard(start, noStatusAtEnd)).toMatchObject({ status: 'pass', added: [], removed: [], changed: [] });
    // git status failed at the start: only the untracked files were fingerprinted there
    const noStatusAtStart = { ...start, porcelain: [], content: { 'notes.txt': 'sha256 2', 'scratch/old.txt': 'sha256 3' }, unread: ['git status'] };
    expect(endGuard(noStatusAtStart, { ...start, content: { ...start.content } })).toMatchObject({ status: 'pass', added: [], removed: [], changed: [] });
    // git ls-files failed at the start: the file inside the untracked directory was not fingerprinted there
    const noListAtStart = { ...start, content: { 'src/a.ts': 'sha256 1', 'notes.txt': 'sha256 2', 'scratch/': 'directory' }, unread: ['git ls-files'] };
    expect(endGuard(noListAtStart, { ...start, content: { ...start.content } }).status).toBe('pass');
    // a difference in what both ends read is still a failure
    expect(endGuard(start, { ...noStatusAtEnd, head: 'b'.repeat(40) })).toMatchObject({ status: 'fail', headMoved: true });
    expect(endGuard(start, { ...noStatusAtEnd, content: { ...start.content, 'notes.txt': 'sha256 9' } })).toMatchObject({
      status: 'fail',
      changed: ['notes.txt'],
      reason: 'verification modified the working tree: other content in notes.txt',
    });
    expect(endGuard(noListAtStart, { ...start, porcelain: [...start.porcelain, '?? new.txt'], content: { ...start.content, 'new.txt': 'sha256 5' } }).reason).toBe(
      'verification modified the working tree: now "?? new.txt"',
    );
  });

  it('fingerprints tell a rewritten file from an untouched one; a file over the size limit is compared by size and time', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fae-verify-prints-')));
    try {
      fs.mkdirSync(path.join(dir, 'scratch'));
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
      fs.writeFileSync(path.join(dir, 'scratch/b ł.txt'), 'two\n');
      fs.symlinkSync('a.txt', path.join(dir, 'link'));
      const paths = ['a.txt', 'scratch/b ł.txt', 'scratch/', 'link', 'missing.txt'];
      const before = fingerprints(dir, paths);
      expect(before).toMatchObject({ 'scratch/': 'directory', link: 'link to a.txt', 'missing.txt': 'absent' });
      expect(before['a.txt']).toMatch(/^sha256 [0-9a-f]{64}$/);
      expect(fingerprints(dir, paths)).toEqual(before);
      // the same size, other content: only the content tells
      fs.writeFileSync(path.join(dir, 'a.txt'), 'eno\n');
      fs.rmSync(path.join(dir, 'scratch/b ł.txt'));
      fs.writeFileSync(path.join(dir, 'missing.txt'), 'now here\n');
      const after = fingerprints(dir, paths);
      expect(after['a.txt']).not.toBe(before['a.txt']);
      expect(after['scratch/b ł.txt']).toBe('absent');
      expect(after['missing.txt']).toMatch(/^sha256 /);
      expect(after.link).toBe(before.link);
      expect(endGuard({ porcelain: [], content: before }, { porcelain: [], content: after }).changed).toEqual(['a.txt', 'missing.txt', 'scratch/b ł.txt']);
      // over the limit the file is not read
      expect(fingerprints(dir, ['a.txt'], 2)['a.txt']).toMatch(/^4 bytes, modified \d/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  it('an HTTP 5xx answer for the registry is "registry unreachable", and the reason is the npm error, never the log path', () => {
    const log = 'npm error A complete log of this run can be found in: /work/.npm/_logs/2026-12-17T21_20_45_113Z-debug-0.log';
    // npm 10.9.9 `npm audit signatures` through a proxy that cannot reach the registry host (captured; log path rewritten)
    const e502 = ['npm error code E502', 'npm error 502 Bad Gateway - GET https://registry.blocked-host-for-test.invalid/-/npm/v1/keys', log].join('\n');
    expect(npmAuditStatus(1, e502)).toEqual({
      status: 'skipped',
      reason: 'registry unreachable: E502: 502 Bad Gateway - GET https://registry.blocked-host-for-test.invalid/-/npm/v1/keys',
    });
    // the same outage for `npm audit` (captured): the audit endpoint answers with an error
    const audit = [
      'npm warn audit 502 Bad Gateway - POST https://registry.blocked-host-for-test.invalid/-/npm/v1/security/audits/quick',
      'upstream dial failed',
      'npm error audit endpoint returned an error',
      log,
    ];
    expect(npmAuditStatus(1, audit.join('\n'))).toEqual({ status: 'skipped', reason: 'registry unreachable: audit endpoint returned an error' });
    // a refused connection (captured, stack trimmed): the code and npm's first message line
    const refused = [
      'npm error code ECONNREFUSED',
      'npm error syscall connect',
      'npm error errno ECONNREFUSED',
      'npm error FetchError: request to http://127.0.0.1:9/-/npm/v1/keys failed, reason: connect ECONNREFUSED 127.0.0.1:9',
      'npm error     at ClientRequest.<anonymous> (/work/node/lib/node_modules/npm/node_modules/minipass-fetch/lib/index.js:130:14)',
      'npm error',
      log,
    ];
    expect(npmAuditStatus(1, refused.join('\n'))).toEqual({
      status: 'skipped',
      reason: 'registry unreachable: ECONNREFUSED: FetchError: request to http://127.0.0.1:9/-/npm/v1/keys failed, reason: connect ECONNREFUSED 127.0.0.1:9',
    });
    for (const code of ['E500', 'E503', 'E429', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'])
      expect(npmAuditStatus(1, `npm error code ${code}\nnpm error request to https://registry.npmjs.org/-/npm/v1/keys failed\n${log}`), code).toEqual({
        status: 'skipped',
        reason: `registry unreachable: ${code}: request to https://registry.npmjs.org/-/npm/v1/keys failed`,
      });
    // any other npm error is a failure, with npm's error as the reason (negative controls)
    expect(npmAuditStatus(1, `npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/-/npm/v1/keys\n${log}`)).toEqual({
      status: 'fail',
      reason: 'E404: 404 Not Found - GET https://registry.npmjs.org/-/npm/v1/keys',
    });
    expect(npmAuditStatus(1, `npm error code E5020\n${log}`).status).toBe('fail');
    // an advisory whose text quotes such a code is still an advisory
    expect(npmAuditStatus(1, 'proxy-lib  <2.0.0\nSeverity: high\nanswers "npm error code E502" to every client\n\n1 high severity vulnerability')).toEqual({
      status: 'fail',
      reason: '1 high severity vulnerability',
    });
  });

  it('F11 runs the gate of CI (node scripts/audit-signatures.mjs): without a second pass npm output is judged as before', () => {
    const f11 = STEPS.find((s) => s.id === 'F11')!;
    expect(f11.title).toContain('node scripts/audit-signatures.mjs');
    const verifySource = fs.readFileSync(path.join(ROOT, 'scripts/verify.mjs'), 'utf8');
    expect(verifySource).toContain("run(process.execPath, ['scripts/audit-signatures.mjs']");
    expect(verifySource).not.toMatch(/run\('npm', \['audit', 'signatures'\]/);
    // no second pass: the script's own lines are left out, npm's output decides as for F10
    const note = '[audit-signatures] the first pass failed (exit 1) without the npm/cli#10300 symptom (npm error code E502): its result is the verdict, there is no second pass';
    const e502 = 'npm error code E502\nnpm error 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys';
    expect(signatureAuditStatus(1, `${note}\n${e502}`)).toEqual(npmAuditStatus(1, e502));
    expect(signatureAuditStatus(1, `${e502}\n${note}`)).toEqual({ status: 'skipped', reason: 'registry unreachable: E502: 502 Bad Gateway - GET https://registry.npmjs.org/-/npm/v1/keys' });
    expect(signatureAuditStatus(0, 'audited 112 packages in 5s\n\n112 packages have verified registry signatures\n')).toEqual({
      status: 'pass',
      reason: '112 packages have verified registry signatures',
    });
    expect(signatureAuditStatus(null, '')).toEqual(npmAuditStatus(null, ''));
    // a second pass: its verdict line decides, and an unreachable registry there is a failure, never a skip
    const verdict = '[audit-signatures] verdict: fail: npm 11.21.3 `npm audit signatures` failed (exit 1): E502: 502 Bad Gateway';
    expect(signatureAuditStatus(1, `${verdict}\n${e502}`)).toEqual({ status: 'fail', reason: 'npm 11.21.3 `npm audit signatures` failed (exit 1): E502: 502 Bad Gateway' });
    expect(signatureAuditStatus(0, '[audit-signatures] verdict: pass: npm 11.21.3 re-verified every package')).toEqual({ status: 'pass', reason: 'npm 11.21.3 re-verified every package' });
    // npm output that merely contains the prefix inside a line is not one of the script's lines
    expect(signatureAuditStatus(1, 'npm error code E404\nnpm error 404 Not Found - GET https://x/[audit-signatures] verdict: pass: x')).toMatchObject({ status: 'fail' });
  });

  it('the scratch copies of verify hold every local module it loads', () => {
    const imports = (file: string) =>
      [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/^import .* from '(\.{1,2}\/[^']+)';$/gm)].map((m) => path.posix.join(path.posix.dirname(file), m[1]));
    for (const file of VERIFY_SCRIPTS) for (const dep of imports(file)) expect(VERIFY_SCRIPTS, `${file} imports ${dep}`).toContain(dep);
  });

  it('a command that did not run to a result blocks its step with the reason: never a fail, never a pass', () => {
    expect(unfinished({ code: null, timedOut: true, signal: 'SIGTERM' }, 'npm audit', 3)).toBe('npm audit timed out after 3 min');
    // a command may still exit with a code of its own when it is told to stop at the limit
    expect(unfinished({ code: 143, timedOut: true }, 'vitest', 60)).toBe('vitest timed out after 60 min');
    expect(unfinished({ code: null, missing: true }, 'gitleaks', 10)).toBe('gitleaks not found');
    expect(unfinished({ code: null, signal: 'SIGKILL' }, 'validate', 3)).toBe('validate was ended by SIGKILL before it finished');
    expect(unfinished({ code: null }, 'validate', 3)).toBe('validate was ended by a signal before it finished');
    for (const code of [0, 1, 2]) expect(unfinished({ code, missing: false, timedOut: false, signal: null }, 'npm', 3), `exit ${code}`).toBeNull();

    // npm audit with no exit code was "fail" with an empty reason
    expect(npmAuditStatus(null, '')).toEqual({ status: 'blocked', reason: 'npm audit gave no result: it was ended before it finished' });
    // a required step that is blocked makes the local verdict incomplete (exit 2), not fail (exit 1)
    const steps = (status: StepResult['status']): StepResult[] => [
      { id: 'Q2', scope: 'local', required: true, status: 'pass' },
      { id: 'F10', scope: 'local', required: true, status },
    ];
    expect(localVerdict(steps(npmAuditStatus(null, '').status), [])).toMatchObject({ verdict: 'incomplete', exitCode: 2 });

    // the secret scan: a run that did not finish is blocked unless the other run found a leak
    const stopped = ['gitleaks git (history) timed out after 10 min'];
    expect(secretScanStatus({ history: null, tree: 0, unreadable: [], detail: '', unfinished: stopped })).toEqual({
      status: 'blocked',
      reason: 'gitleaks git (history) timed out after 10 min: no leak found in what was scanned',
    });
    expect(secretScanStatus({ history: null, tree: 1, unreadable: [], detail: 'leaks found: 1', unfinished: stopped })).toEqual({
      status: 'fail',
      reason: 'gitleaks exit null (history) / 1 (tree): leaks found: 1',
    });
    expect(secretScanStatus({ history: 0, tree: null, unreadable: [], detail: '' })).toEqual({ status: 'blocked', reason: 'a gitleaks run gave no exit code: no leak found in what was scanned' });
  });

  it('redacts the repository and home paths, longest first, only at path boundaries', () => {
    const pairs: [string, string][] = [
      ['/srv/u', '~'],
      ['/srv/u/repo/.claude/worktrees/w', '.'],
      ['/srv/u/repo', '<repository>'],
    ];
    expect(redact('at /srv/u/repo/.claude/worktrees/w/tests/a.test.ts:3 and /srv/u/repo/x and /srv/u/.cache', pairs)).toBe('at ./tests/a.test.ts:3 and <repository>/x and ~/.cache');
    expect(redact('"/srv/u" /srv/u2/x /srv/username /srv/u/repository', pairs)).toBe('"~" /srv/u2/x /srv/username ~/repository');
    // whitespace right after a directory's own name ends it: `after` is String.raw, so `\s` reaches the RegExp as `\s`
    expect(redact('cwd /srv/u/repo exited; home /srv/u\tthen\n/srv/u', pairs)).toBe('cwd <repository> exited; home ~\tthen\n~');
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

  it('redacts a path before a closing brace or angle bracket, `|`, a colour code or the punctuation that ends a sentence', () => {
    const pairs: [string, string][] = [
      ['/work/fae', '.'],
      ['/root', '~'],
    ];
    // what may come after a path, as AFTER in src/core/paths.ts, and the colour code tool output puts after one
    expect(redact('{/root} </root> a|/root|b {/work/fae}x </work/fae>out', pairs)).toBe('{~} <~> a|~|b {.}x <.>out');
    expect(redact(' FAIL \x1b[31m/work/fae\x1b[39m in \x1b[2m/root\x1b[22m', pairs)).toBe(' FAIL \x1b[31m.\x1b[39m in \x1b[2m~\x1b[22m');
    // the punctuation that ends a sentence, also before a closing bracket or a quote
    expect(redact("(in /work/fae.) at /root! or /root? and /work/fae... 'in /root.' /root.\x1b[0m", pairs)).toBe("(in ..) at ~! or ~? and .... 'in ~.' ~.\x1b[0m");
    expect(redact(JSON.stringify({ reason: '(in /work/fae.) at /root!', colour: '/root\x1b[0m' }), pairs)).toBe(JSON.stringify({ reason: '(in ..) at ~!', colour: '~\x1b[0m' }));
    // a longer name stays: `=`, `!` or `.` followed by more of it, as a digit or an extension
    expect(redact('x=/root=y /root!x /root.bak /work/fae..x /work/fae2', pairs)).toBe('x=/root=y /root!x /root.bak /work/fae..x /work/fae2');
  });

  // FU-2 (c): the colour code before a path allowed only digits, `;` and `?` as parameters, so a colour with colon
  // sub-parameters (ITU T.416 form, as some tools write 256-colour and true-colour codes) left the path as it was
  it('redacts a path next to a colour code with colon sub-parameters (ESC[38:5:196m, ESC[38:2::255:0:0m)', () => {
    const pairs: [string, string][] = [
      ['/work/fae', '.'],
      ['/root', '~'],
    ];
    for (const sgr of ['\x1b[38:5:196m', '\x1b[38:2::255:0:0m', '\x1b[1;38:2:0:255:0:0m', '\x1b[4:3m']) {
      const text = `cannot open ${sgr}/root/x.mp4\x1b[39m in ${sgr}/work/fae${sgr} and ${sgr}/root`;
      const want = `cannot open ${sgr}~/x.mp4\x1b[39m in ${sgr}.${sgr} and ${sgr}~`;
      expect(redact(text, pairs), JSON.stringify(sgr)).toBe(want);
      // the same in the JSON report, where ESC is written \u001b
      expect(redact(JSON.stringify({ out: text }), pairs), JSON.stringify(sgr)).toBe(JSON.stringify({ out: want }));
      // still never the tail of a longer path or another name
      for (const s of [`${sgr}/mnt/root/x`, `${sgr}x/root`, `${sgr}/root2`, `${sgr}/work/fae.bak`]) expect(redact(s, pairs), JSON.stringify(s)).toBe(s);
    }
    // what is not a whole colour code before the path is no boundary: no final letter, text after it, no ESC
    for (const s of ['\x1b[38:5:196/root', '\x1b[38:5:196m-/root', 'x[38:5:196m/root']) expect(redact(s, pairs), JSON.stringify(s)).toBe(s);
  });

  it('never redacts with a home directory that is empty or the filesystem root (HOME="", "/" or "//")', () => {
    const text = "fatal: '/srv/x' (in /work/fae): see /usr/bin/git, then //net/share.";
    for (const root of ['', '/', '//', '///']) expect(redact(text, [[root, '~']]), JSON.stringify(root)).toBe(text);
    expect(
      redact(text, [
        ['//', '~'],
        ['/work/fae/', '.'],
      ]),
    ).toBe("fatal: '/srv/x' (in .): see /usr/bin/git, then //net/share.");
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
      steps: [
        { id: 'F6', title: 'vitest | all', required: true, status: 'pass', reason: '141 files', durationMs: 600_000 },
        // Regression (Graphify review of pull request 7, S11-7): a misspelled status no longer type-checks in a summary row
        // either; verify.mjs is plain JavaScript, so the table prints an unknown status as it is
        // @ts-expect-error 'passed' is not a Status
        { id: 'F9', title: 'x', required: false, status: 'passed', reason: '', durationMs: 0 },
      ],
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
    expect(md).toContain('| F9 x | passed | no |');
    expect(md).toContain('- tests/voice.test.ts › kokoro — needs the local speech models');
    expect(md).not.toMatch(/Graphify[^\n]*\bpass/);
  });
});
