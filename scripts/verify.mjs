#!/usr/bin/env node
/**
 * One verification entry point (docs/TESTING.md):
 *
 *   npm run verify -- --preflight   read-only: git state, HEAD against the remote, worktrees, CI runs for HEAD, settings
 *   npm run verify -- --quick       inner loop, never a gate: environment, typecheck, format check, npm run test:quick
 *   npm run verify                  full run at the end of a stage (13–15 min on 4 vCPU: run it in the background)
 *
 * Every step records pass | fail | skipped | blocked | not-run with its reason, command, time and tool version, and a
 * failure does not stop the run. Three verdicts are reported and never merged: local (exit 0 pass, 1 fail,
 * 2 incomplete), CI for the HEAD commit, and Graphify (an agent step: never checked here, never reported as passed).
 * The report goes to output/verify/<sha>-<UTC>.{json,md}; the Markdown summary is printed for the integration
 * merge-commit or pull request body (output/ does not survive the container).
 *
 * Nothing is rendered on ARCHIVE 001–003 and no tracked file is written: the end guard compares HEAD,
 * `git status --porcelain`, the staged changes and the content of every changed or untracked file with the start (it
 * cannot see git-ignored files). The report records no host name, user name or home path. The step table,
 * the verdict rules and the parsers are pure functions in scripts/lib/verify-steps.mjs (tests/verify.test.ts).
 *
 * Every command runs in its own process group (scripts/lib/verify-run.mjs): one that runs past its step's limit is
 * ended together with everything it started (SIGTERM, then SIGKILL), and one that is still running when verify is
 * interrupted (exit 129, 130 or 143: no verdict, no report) gets SIGTERM with everything it started.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from './lib/audit-signatures.mjs';
import * as R from './lib/verify-run.mjs';
import * as V from './lib/verify-steps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let opts;
try {
  opts = V.parseArgs(process.argv.slice(2), process.env);
} catch (e) {
  console.error(`${e.message}\n${V.USAGE}`);
  process.exit(64);
}
if (opts.help) {
  console.log(V.USAGE);
  process.exit(0);
}

// when verify ends before a command does (an interrupt, an error): end that command's process group too, and remove
// the copy of the tree that F12 makes for its scan
R.cleanUpOnExit();
// an error of this script itself: nothing was verified, which is "incomplete" (exit 2), never "a check failed" (exit 1)
process.on('uncaughtException', (e) => {
  console.error(`[verify] error in scripts/verify.mjs, no verdict: ${e?.stack ?? e}`);
  process.exit(V.EXIT.incomplete);
});

/**
 * Run a command in the repository; never throws. A command that runs past its limit is ended with everything it
 * started (its process group, scripts/lib/verify-run.mjs).
 */
const run = (cmd, args, { env = {}, timeoutMin = 10 } = {}) => R.run(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, timeoutMs: timeoutMin * 60_000 });
/** The output of a git command exactly as printed (for `-z` output: V.nulFields), or null when it failed. */
const gitRaw = async (...args) => {
  const r = await run('git', args, { timeoutMin: 2 });
  return r.code === 0 ? r.stdout : null;
};
/** A git command's output without its trailing newline; its start is kept (a status column can be a space). */
const git = async (...args) => (await gitRaw(...args))?.trimEnd() ?? null;
const firstLine = (s) =>
  String(s)
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';
const tail = (s, n = 30) => String(s).trimEnd().split('\n').slice(-n).join('\n');
const pkgVersion = (name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
};

const commonDir = await git('rev-parse', '--path-format=absolute', '--git-common-dir');
const MAIN_ROOT = commonDir ? path.dirname(commonDir) : ROOT;
const PATHS = [[ROOT, '.'], [MAIN_ROOT, '<repository>'], ...homeDirs().map((d) => [d, '~'])];
/**
 * The home directory as HOME gives it (os.homedir()) and as the user database does (os.userInfo()): HOME can be empty
 * or `/` while the user's own home directory, which names them, is still in tool output. Only absolute paths that are
 * not the filesystem root. None when the system knows none: both throw when HOME is unset and the user has no passwd
 * entry.
 */
function homeDirs() {
  const dirs = [];
  for (const read of [() => os.homedir(), () => os.userInfo().homedir]) {
    try {
      const d = read();
      if (typeof d === 'string' && path.isAbsolute(d) && d.replace(/\/+$/, '') && !dirs.includes(d)) dirs.push(d);
    } catch {
      // no home directory known this way
    }
  }
  return dirs;
}
const redact = (text) => V.redact(text, PATHS);
const shownPath = (p) => {
  const rel = path.relative(MAIN_ROOT, p);
  return rel === '' ? '<repository>' : rel.startsWith('..') || path.isAbsolute(rel) ? `<outside the repository>/${path.basename(p)}` : `<repository>/${rel}`;
};

const startedAt = new Date();
const sha = await git('rev-parse', 'HEAD');
if (!sha) {
  console.error('not a git checkout: npm run verify needs the repository');
  // nothing was verified: incomplete, not "a check failed"
  process.exit(V.EXIT.incomplete);
}
const short = await git('rev-parse', '--short', 'HEAD');
/** What the Graphify review ledger records for HEAD (a clause of P3's reason and of the Graphify verdict; never a pass). */
const ledgerClause = V.graphifyLedgerClause(
  (() => {
    try {
      return fs.readFileSync(path.join(ROOT, V.GRAPHIFY_LEDGER), 'utf8');
    } catch {
      return null;
    }
  })(),
  sha,
);
const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
/**
 * What the end guard compares (V.endGuard): HEAD, the status entries, the staged changes, and the content of every
 * file with a local change and of every untracked file that is not ignored; `also`: paths to fingerprint as well.
 * `unread` names what git could not tell.
 */
async function treeState(also = []) {
  const [head, status, index, untracked] = [await git('rev-parse', 'HEAD'), await gitRaw(...V.GIT_STATUS_ARGS), await gitRaw(...V.GIT_STAGED_ARGS), await gitRaw(...V.GIT_UNTRACKED_FILES_ARGS)];
  const unread = Object.entries({ HEAD: head, 'git status': status, 'git diff-index': index, 'git ls-files': untracked })
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  const paths = [...V.porcelainPaths(status ?? ''), ...V.nulFields(untracked ?? ''), ...also];
  return { head, status: status ?? '', porcelain: V.porcelainEntries(status ?? ''), index, content: R.fingerprints(ROOT, paths), unread };
}
const stateStart = await treeState();
const statusStart = stateStart.status;
const porcelainStart = stateStart.porcelain;
const stamp = startedAt
  .toISOString()
  .replace(/[-:]/g, '')
  .replace(/\.\d+Z$/, 'Z');
const outDir = path.join(ROOT, 'output', 'verify');
const base = `${short}-${stamp}`;
const load1Start = os.loadavg()[0];
const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
const workersArgs = opts.workers ? [`--maxWorkers=${opts.workers}`] : [];
const vitestBin = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');

const ctx = {
  tools: { node: process.version, git: ((await git('--version')) ?? '').replace(/^git version /, '') },
  warnings: [],
  ci: null,
  ciRead: false,
  repo: null,
  ffmpegOk: false,
  tests: null,
  testsRan: false,
};

const pass = (reason, extra = {}) => ({ status: 'pass', reason, ...extra });
const fail = (reason, extra = {}) => ({ status: 'fail', reason, ...extra });
const skipped = (reason, extra = {}) => ({ status: 'skipped', reason, ...extra });
const blocked = (reason, extra = {}) => ({ status: 'blocked', reason, ...extra });

/**
 * A blocked step when a command did not run to a result (not found, past its limit, ended by a signal), else null:
 * such a run says nothing about the code, so it is never a fail and never a pass (V.unfinished).
 */
const unfinishedStep = (r, what, timeoutMin, extra = {}) => {
  const why = V.unfinished(r, what, timeoutMin);
  return why ? blocked(why, { ...extra, output: tail(r.out) }) : null;
};

/** A command step: pass on exit 0 (and `ok(output)`), blocked when the command did not run to a result, fail otherwise. */
async function commandStep(cmd, args, { env, timeoutMin, ok = () => true, tool, display } = {}) {
  const command = display ?? [cmd, ...args].join(' ');
  const r = await run(cmd, args, { env, timeoutMin });
  const stopped = unfinishedStep(r, cmd, timeoutMin, { command, tool });
  if (stopped) return stopped;
  if (r.code === 0 && ok(r.out)) return pass(firstLine(tail(r.out, 1)) || 'exit 0', { command, tool });
  return fail(`exit ${r.code}: ${firstLine(tail(r.out, 3))}`, { command, tool, output: tail(r.out) });
}

/** `gh api <path>` as JSON, or { error } (gh missing, not authorised, offline): the real query decides, not `gh auth status`. */
async function ghJson(apiPath) {
  const r = await run('gh', ['api', apiPath], { timeoutMin: 1 });
  if (r.missing) return { error: 'gh not installed' };
  if (r.code !== 0) return { error: `gh api failed: ${firstLine(r.out).slice(0, 200)}` };
  try {
    return { data: JSON.parse(r.stdout) };
  } catch {
    return { error: 'gh api returned no JSON' };
  }
}

async function readCi() {
  const runs = await ghJson(`repos/${ctx.repo}/actions/runs?head_sha=${sha}&per_page=100`);
  if (runs.error) return { error: runs.error };
  const withJobs = [];
  // per event: the runs of this branch first, and on to the next run only while none has a result (ciVerdict's rule)
  for (const pool of V.ciCandidates(runs.data.workflow_runs ?? [], branch))
    for (const r of pool) {
      const jobs = await ghJson(`repos/${ctx.repo}/actions/runs/${r.id}/jobs?per_page=100`);
      if (jobs.error) return { error: jobs.error };
      const run = { id: r.id, path: r.path, name: r.name, event: r.event, status: r.status, created_at: r.created_at, head_branch: r.head_branch, jobs: jobs.data.jobs ?? [] };
      withJobs.push(run);
      if (!V.ciNoResult(run)) break;
    }
  return { verdict: V.ciVerdict(withJobs, branch) };
}

async function changedFiles() {
  const mergeBase = await git('merge-base', 'HEAD', 'origin/main');
  if (!mergeBase) {
    ctx.warnings.push('no origin/main to compare with: a skipped gated test (GATES) blocks a pass');
    return null;
  }
  return V.changeSet((await gitRaw(...V.gitDiffNamesArgs(mergeBase))) ?? '', statusStart);
}

async function runVitest(args, outFile, timeoutMin) {
  const v = V.vitestRunArgs(ROOT, outFile, [...workersArgs, ...args]);
  // a file left from an earlier run must never stand in for this run's record
  for (const f of [outFile, v.errorsFile]) fs.rmSync(f, { force: true });
  const r = await run(process.execPath, [vitestBin, ...v.args], {
    env: { FAE_TEST_TIER: opts.tier === 'quick' ? 'quick' : 'full', ...v.env },
    timeoutMin,
  });
  // the errors the JSON report leaves out (describe-level hooks, unhandled errors); null if missing: vitestAudit fails it
  let runErrors = null;
  try {
    runErrors = JSON.parse(fs.readFileSync(v.errorsFile, 'utf8'));
  } catch {
    runErrors = null;
  }
  let audit = null;
  try {
    audit = V.vitestAudit(JSON.parse(fs.readFileSync(outFile, 'utf8')), ROOT, runErrors);
  } catch {
    audit = null;
  }
  return { ...r, audit };
}

const STEP_IMPL = {
  async P1() {
    let fetchError = null;
    if (opts.fetch) {
      const f = await run('git', ['fetch', '--prune', '--quiet', 'origin'], { timeoutMin: 2 });
      if (f.code !== 0) fetchError = firstLine(f.out).slice(0, 200) || `exit ${f.code}`;
    }
    const upstream = branch ? await git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}') : null;
    const track = branch ? ((await git('for-each-ref', '--format=%(upstream:track)', `refs/heads/${branch}`)) ?? '') : '';
    const counts = async (range) => {
      const c = await git('rev-list', '--left-right', '--count', range);
      return c ? /** @type {[number, number]} */ (c.split(/\s+/).map(Number)) : null;
    };
    const hasMain = (await git('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main')) !== null;
    const state = {
      branch,
      porcelain: porcelainStart,
      upstream,
      upstreamGone: track.includes('[gone]'),
      aheadBehindUpstream: upstream ? await counts('HEAD...@{u}') : null,
      aheadBehindMain: hasMain ? await counts('HEAD...origin/main') : null,
      shallow: (await git('rev-parse', '--is-shallow-repository')) === 'true',
      fetchError,
    };
    const a = V.assessGit(state);
    ctx.warnings.push(...a.warnings);
    const worktrees = V.parseWorktrees((await git('worktree', 'list', '--porcelain')) ?? '');
    const locked = worktrees.filter((w) => w.locked);
    if (worktrees.length > 1)
      ctx.warnings.push(`${worktrees.length} worktrees (${locked.length} locked: in use by a running workflow, never touch them); remove an integrated one with git worktree remove`);
    const merged = (hasMain ? ((await git('branch', '--merged', 'origin/main', '--format=%(refname:short)')) ?? '') : '').split('\n').filter((b) => b && b !== 'main' && b !== branch);
    if (merged.length) ctx.warnings.push(`local branches already merged into origin/main (git branch -d once their worktree is gone): ${merged.join(', ')}`);
    return {
      status: a.status,
      reason: a.reason,
      command: `git fetch --prune origin; git status --porcelain; git rev-list --left-right --count HEAD...@{u} / HEAD...origin/main; git worktree list`,
      tool: `git ${ctx.tools.git}`,
      details: { worktrees: worktrees.map((w) => ({ path: shownPath(w.path), branch: w.branch, head: w.head.slice(0, 7), locked: w.locked })), mergedBranches: merged },
    };
  },

  async P2() {
    const gh = await run('gh', ['--version'], { timeoutMin: 1 });
    const tool = gh.code === 0 ? firstLine(gh.out) : 'gh not installed';
    ctx.repo = V.githubRepo(await git('remote', 'get-url', 'origin'));
    if (!ctx.repo) return skipped('cannot tell the GitHub repository from the origin remote', { tool });
    const r = await readCi();
    if (r.error) {
      ctx.ci = { verdict: 'not checked', line: `not checked — ${r.error}`, runs: [] };
      return skipped(`gh unavailable: ${r.error}`, { command: `gh api repos/${ctx.repo}/actions/runs?head_sha=<HEAD>`, tool });
    }
    ctx.ci = r.verdict;
    ctx.ciRead = true;
    return pass(`read: CI for HEAD ${r.verdict.verdict} (see the CI verdict)`, { command: `gh api repos/${ctx.repo}/actions/runs?head_sha=<HEAD> and …/runs/<id>/jobs`, tool });
  },

  P3() {
    return {
      status: 'not-run',
      reason: `agent step: read the Graphify review for ${short} with the review tool and report it as completed (findings triaged, actionable ones fixed with a regression test), pending or missing; reviews exist only for pull requests; ${ledgerClause}`,
    };
  },

  async P4() {
    if (!ctx.repo) return skipped('no GitHub repository (P2)');
    const repo = await ghJson(`repos/${ctx.repo}`);
    if (repo.error) return skipped(`not readable: ${repo.error}`);
    const notes = [`${repo.data.visibility ?? 'unknown'} repository`, `pull requests ${repo.data.has_pull_requests === false ? 'disabled' : 'enabled'}`];
    if (repo.data.has_pull_requests === false)
      ctx.warnings.push('pull requests are disabled (owner action O1): nothing reaches main without a bypass, Dependabot cannot open updates, and no commit can get a Graphify review');
    const sets = await ghJson(`repos/${ctx.repo}/rulesets`);
    if (sets.error) notes.push(`rulesets not readable (${sets.error})`);
    else {
      notes.push(`${sets.data.length} ruleset(s)`);
      for (const s of sets.data) {
        const d = await ghJson(`repos/${ctx.repo}/rulesets/${s.id}`);
        if (d.error) notes.push(`ruleset ${s.name}: not readable`);
        else if (d.data.current_user_can_bypass && d.data.current_user_can_bypass !== 'never')
          ctx.warnings.push(
            `ruleset "${s.name}" lets this token bypass it (current_user_can_bypass=${d.data.current_user_can_bypass}): never push to main directly or use a bypass; owner action O2 adds a ruleset without bypass`,
          );
      }
    }
    return pass(`read: ${notes.join('; ')}`, { command: `gh api repos/${ctx.repo} and …/rulesets` });
  },

  async Q0() {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const range = pkg.engines?.node ?? '';
    const ok = V.nodeSatisfies(process.version, range);
    const npm = await run('npm', ['--version'], { timeoutMin: 1 });
    Object.assign(ctx.tools, {
      npm: npm.code === 0 ? npm.out.trim() : 'missing',
      typescript: pkgVersion('typescript'),
      prettier: pkgVersion('prettier'),
      vitest: pkgVersion('vitest'),
      playwright: pkgVersion('playwright'),
    });
    const found = [];
    const missing = [];
    const ff = await run('ffmpeg', ['-hide_banner', '-filters'], { timeoutMin: 1 });
    if (ff.missing || ff.code !== 0) missing.push('ffmpeg (encode and analysis tests are blocked)');
    else {
      const lacks = ['subtitles', 'flite', 'rubberband', 'xfade', 'ebur128', 'blackdetect', 'signalstats', 'atempo'].filter((f) => !new RegExp(`^ [A-Z.|]+ ${f} `, 'm').test(ff.out));
      if (!/libx264/.test((await run('ffmpeg', ['-hide_banner', '-encoders'], { timeoutMin: 1 })).out)) lacks.push('libx264');
      ctx.tools.ffmpeg = (firstLine((await run('ffmpeg', ['-version'], { timeoutMin: 1 })).out).split(' ')[2] ?? '?') + (lacks.length ? ` (lacks ${lacks.join(', ')})` : '');
      if (lacks.length) missing.push(`ffmpeg filters ${lacks.join(', ')}`);
      else ctx.ffmpegOk = true;
      found.push('ffmpeg');
    }
    const py = await run('python3', ['--version'], { timeoutMin: 1 });
    if (py.code === 0) {
      found.push('python3');
      ctx.tools.python3 = py.out.trim().replace(/^Python /, '');
    } else missing.push('python3');
    const blenders = [
      process.env.FAE_BLENDER,
      'blender',
      ...(fs.existsSync('/opt')
        ? fs
            .readdirSync('/opt')
            .filter((d) => /^blender-/.test(d))
            .sort()
            .reverse()
            .map((d) => `/opt/${d}/blender`)
        : []),
    ].filter(Boolean);
    const probes = [];
    for (const b of blenders) probes.push({ b, r: await run(b, ['--version'], { timeoutMin: 1 }) });
    const bl = probes.find((x) => x.r.code === 0);
    if (bl) {
      found.push('Blender');
      ctx.tools.blender = firstLine(bl.r.out).replace(/^Blender /, '');
    } else missing.push('Blender (Blender-gated tests skip: scripts/setup-blender.sh)');
    const chrome = await run(process.execPath, ['-e', "process.stdout.write(require('playwright').chromium.executablePath())"], { timeoutMin: 1 });
    if (chrome.code === 0 && fs.existsSync(chrome.stdout)) found.push('Chromium');
    else missing.push('Chromium (npx playwright install chromium)');
    const leaks = await gitleaksBinary();
    if (leaks) {
      found.push('gitleaks');
      ctx.tools.gitleaks = leaks.version;
    } else missing.push('gitleaks (not on PATH, $GITLEAKS unset: the secret scan is left to CI)');
    const reason = `Node ${process.version} ${ok ? 'satisfies' : 'does not satisfy'} engines.node "${range}"; found: ${found.join(', ') || 'none'}; missing: ${missing.join('; ') || 'none'}`;
    const res = ok ? pass(reason) : fail(ok === null ? `engines.node "${range}" is not a ">=" range` : reason);
    return { ...res, command: 'node/npm/ffmpeg/python3/blender --version, playwright chromium path, gitleaks version', tool: `node ${process.version}` };
  },

  // plain node, never `npm run`: npm applies the project .npmrc to `npm run` (docs/DEPENDENCIES.md)
  Q1: () => commandStep(process.execPath, ['scripts/deps-report.mjs', '--check'], { timeoutMin: 3, tool: `node ${process.version}`, display: 'node scripts/deps-report.mjs --check' }),
  Q2: () => commandStep('npm', ['run', '-s', 'typecheck'], { timeoutMin: 10, tool: `typescript ${ctx.tools.typescript ?? pkgVersion('typescript')}` }),
  Q3: () => commandStep('npm', ['run', '-s', 'format:check'], { timeoutMin: 5, tool: `prettier ${ctx.tools.prettier ?? pkgVersion('prettier')}` }),
  Q4: () => commandStep('npm', ['run', '-s', 'fae', '--', 'engines'], { timeoutMin: 3, ok: (out) => /compatibility: OK/.test(out) }),

  async Q5() {
    const ids = ['projects', 'testbeds'].flatMap((dir) =>
      fs.existsSync(path.join(ROOT, dir))
        ? fs
            .readdirSync(path.join(ROOT, dir))
            .filter((id) => fs.existsSync(path.join(ROOT, dir, id, 'project.json')))
            .sort()
            .map((id) => ({ dir, id }))
        : [],
    );
    const bad = [];
    const stopped = [];
    let warnings = 0;
    for (const { dir, id } of ids) {
      const r = await run('npm', ['run', '-s', 'fae', '--', 'validate', id], { timeoutMin: 3 });
      const w = /valid \((\d+) warning/.exec(r.out);
      if (w) warnings += Number(w[1]);
      const why = V.unfinished(r, 'validate', 3);
      if (why) stopped.push(`${dir}/${id}: ${why}`);
      else if (r.code !== 0) bad.push(`${dir}/${id}: ${firstLine(tail(r.out, 1))}`);
    }
    const reason = `${ids.length} specs (${ids.filter((x) => x.dir === 'projects').length} projects, ${ids.filter((x) => x.dir === 'testbeds').length} testbeds), ${warnings} warning(s)`;
    // an invalid spec is a failure whatever else happened; a validation that gave no result is not one
    const res = bad.length ? fail(`${[...bad, ...stopped].join('; ')}; ${reason}`) : stopped.length ? blocked(`${stopped.join('; ')}; ${reason}`) : pass(reason);
    return { ...res, command: 'npm run -s fae -- validate <id> for each projects/*/project.json and testbeds/*/project.json' };
  },

  D1() {
    const files = [...V.DOCS_FAST_CHECK];
    return commandStep(process.execPath, [vitestBin, 'run', ...workersArgs, ...files], {
      timeoutMin: 5,
      tool: `vitest ${ctx.tools.vitest ?? pkgVersion('vitest')}`,
      display: ['npx vitest run', ...workersArgs, ...files].join(' '),
    });
  },

  async F6() {
    const quick = opts.tier === 'quick';
    const command = `${quick ? 'FAE_TEST_TIER=quick ' : ''}${V.VITEST_ERRORS_ENV}=output/verify/${base}.vitest.errors.json npx vitest run --reporter=default --reporter=json --outputFile.json=output/verify/${base}.vitest.json --reporter=./${V.VITEST_ERRORS_REPORTER}${workersArgs.length ? ' ' + workersArgs.join(' ') : ''}`;
    const tool = `vitest ${ctx.tools.vitest ?? pkgVersion('vitest')}`;
    if (!ctx.ffmpegOk) return blocked('ffmpeg with the filters scripts/setup.sh checks is missing: the encode and analysis tests cannot run', { command, tool });
    if (reportError) return blocked(`${reportError}: vitest has nowhere to write its JSON report`, { command, tool });
    const out = path.join(outDir, `${base}.vitest.json`);
    const first = await runVitest([], out, quick ? 30 : 60);
    ctx.testsRan = true;
    const stopped = unfinishedStep(first, 'vitest', quick ? 30 : 60, { command, tool });
    if (stopped) return stopped;
    let rerun = null;
    if (first.audit?.timeoutOnly) {
      const files = [...new Set(first.audit.failed.map((t) => t.file))];
      const rerunOut = out.replace(/\.json$/, '.rerun.json');
      // as for the first run: a file left from an earlier run must never stand in for a re-run that wrote none
      fs.rmSync(rerunOut, { force: true });
      const r = await run(process.execPath, [vitestBin, 'run', '--reporter=json', `--outputFile.json=${rerunOut}`, '--maxWorkers=1', ...files], {
        env: { FAE_TEST_TIER: quick ? 'quick' : 'full' },
        timeoutMin: 20,
      });
      let audit = null;
      try {
        audit = V.vitestAudit(JSON.parse(fs.readFileSync(rerunOut, 'utf8')), ROOT);
      } catch {
        audit = null;
      }
      rerun = { exitCode: r.code, audit, unfinished: V.unfinished(r, 'the re-run', 20) };
    }
    ctx.tests = first.audit;
    const s = V.testStepStatus(first.code, first.audit, rerun);
    return { ...s, command, tool, ...(s.status === 'pass' ? {} : { output: tail(first.out, 40) }) };
  },

  async F7() {
    if (!ctx.tests) return blocked(ctx.testsRan ? 'the vitest run wrote no readable JSON report' : 'no vitest run (F6 did not run)');
    const s = V.skipAudit(ctx.tests.skipped, await changedFiles(), opts.tier);
    return s.status === 'pass' ? pass(s.reason) : blocked(s.reason);
  },

  F8: () => commandStep('npm', ['run', '-s', 'build:runtime'], { timeoutMin: 10, tool: `vite ${pkgVersion('vite')}` }),
  F9: () => ({ status: 'not-run', reason: V.RENDER_NOT_RUN, command: 'npm run -s fae -- stills archive-001-the-last-signal S04:1.5 --quality draft' }),

  async F10() {
    const r = await run('npm', ['audit', '--omit=dev', '--audit-level=high'], { timeoutMin: 3 });
    return { ...(unfinishedStep(r, 'npm audit', 3) ?? V.npmAuditStatus(r.code, r.out)), command: 'npm audit --omit=dev --audit-level=high', tool: `npm ${ctx.tools.npm}` };
  },
  // the same gate as CI's: `npm audit signatures`, and the pinned npm's second pass only on the npm/cli#10300 symptom
  async F11() {
    const r = await run(process.execPath, ['scripts/audit-signatures.mjs'], { timeoutMin: 6 });
    return {
      ...(unfinishedStep(r, 'the signature audit', 6) ?? V.signatureAuditStatus(r.code, r.out)),
      command: 'node scripts/audit-signatures.mjs',
      tool: `npm ${ctx.tools.npm}; second pass, only on EMISSINGSIGNATUREKEY: npm ${A.PINNED_NPM.version}`,
    };
  },

  async F12() {
    const bin = await gitleaksBinary();
    const ciScan = ctx.ci?.runs?.map((r) => r.jobs['secret-scan']).filter(Boolean) ?? [];
    const command = 'gitleaks git --config .gitleaks.toml --redact --no-banner . ; gitleaks dir … <copy of tracked and untracked, not ignored files>';
    if (!bin) return skipped(`gitleaks not on PATH and $GITLEAKS unset; CI secret-scan for HEAD: ${ciScan.join(', ') || (ctx.ciRead ? 'no run' : 'not read')}`, { command });
    const hist = await run(bin.path, ['git', '--config', '.gitleaks.toml', '--redact', '--no-banner', '.'], { timeoutMin: 10 });
    // why a part was not scanned; a leak that the other part found is a fail all the same (V.secretScanStatus)
    const gaps = [V.unfinished(hist, 'gitleaks git (history)', 10)];
    let tree = null;
    let unreadable = [];
    let tmp = null;
    try {
      // the copy holds the untracked files too: it stays inside the checkout, under the git-ignored output/, and is
      // gone when the step or the process ends; a copy that a killed run left behind is removed first (R.scratchDir)
      tmp = R.scratchDir(outDir, 'tree-');
      // NUL-separated: a name git would print quoted (non-ASCII, a quote, a backslash) names no file, and was left out
      const listed = await gitRaw(...V.GIT_TREE_FILES_ARGS);
      const deleted = await gitRaw(...V.GIT_DELETED_FILES_ARGS);
      if (listed === null || deleted === null) gaps.push('git ls-files failed, so the files of the tree could not be listed and the tree was not scanned');
      else {
        let copied;
        ({ copied, unreadable } = R.copyListedFiles(ROOT, tmp, V.nulFields(listed), V.nulFields(deleted)));
        fs.copyFileSync(path.join(ROOT, '.gitleaks.toml'), path.join(tmp, '.gitleaks.toml'));
        tree = await run(bin.path, ['dir', '--config', path.join(tmp, '.gitleaks.toml'), '--redact', '--no-banner', tmp], { timeoutMin: 10 });
        gaps.push(V.unfinished(tree, 'gitleaks dir (tree)', 10));
        // another run may remove the copy while this one copies or scans (its R.scratchDir took the copy for one left
        // behind): gitleaks dir finds no leak in a path that is gone, and copyListedFiles makes the directory again for
        // the files after the removal. Nothing else puts files in the copy, so one still there was there all along
        const lost = R.missingFiles(tmp, copied).length;
        if (lost) gaps.push(`the copy of the tree lost ${lost} of its ${copied.length} file(s) while the step ran (another run removed it?)`);
      }
    } catch (e) {
      gaps.push(`the tree was not scanned: its copy could not be made under output/verify (${e?.code ?? e?.message ?? e})`);
    } finally {
      // a copy that will not go stays listed, so the exit handler tries again; it never replaces the scan's result
      if (tmp)
        try {
          R.removeScratch(tmp);
        } catch (e) {
          gaps.push(`the copy of the tree could not be removed (${e?.code ?? e?.message ?? e}); verify tries again when it exits`);
        }
    }
    const out = V.redact(`${hist.out}\n${tree?.out ?? ''}`, tmp ? [[tmp, '<tree>']] : []);
    const s = V.secretScanStatus({ history: hist.code, tree: tree ? tree.code : null, unreadable, detail: firstLine(tail(out, 3)), unfinished: gaps.filter(Boolean) });
    return { ...s, command, tool: `gitleaks ${bin.version}`, ...(s.status === 'pass' ? {} : { output: tail(out) }) };
  },

  F13() {
    return {
      status: 'not-run',
      reason: `${opts.withRender ? 'requested with --with-render, refused' : 'opt-in (--with-render)'}: ${V.RENDER_NOT_RUN}`,
      command: 'npm run -s fae -- render <scratch testbed> --shot S01 --quality draft --workers 1',
    };
  },

  async E1() {
    const command = 'git rev-parse HEAD; git status --porcelain=v1 -z; git diff-index --cached HEAD; the content of the changed and untracked files (start and end)';
    const end = await treeState(Object.keys(stateStart.content));
    const unread = [...stateStart.unread.map((w) => `${w} at the start`), ...end.unread.map((w) => `${w} at the end`)];
    const g = V.endGuard(stateStart, end);
    // a difference that was seen is a failure; with none seen, a state git could not tell leaves the question open
    if (g.status === 'pass' && unread.length) return blocked(`git could not tell the state to compare (${unread.join(', ')})`, { command });
    return { status: g.status, reason: g.reason, command };
  },
};

let gitleaksCache;
/** gitleaks from $GITLEAKS or PATH only (config/resources.json keeps the downloaded copy out of package scripts). */
async function gitleaksBinary() {
  if (gitleaksCache !== undefined) return gitleaksCache;
  gitleaksCache = null;
  for (const p of [process.env.GITLEAKS, 'gitleaks'].filter(Boolean)) {
    const r = await run(p, ['version'], { timeoutMin: 1 });
    if (r.code === 0) {
      gitleaksCache = { path: p, version: r.out.trim() };
      break;
    }
  }
  return gitleaksCache;
}

// ---------------------------------------------------------------------------------------------------------------------

// why no report can be written, when it cannot: the steps run and the summary is printed all the same
let reportError = null;
try {
  fs.mkdirSync(outDir, { recursive: true });
} catch (e) {
  reportError = `cannot create output/verify (${e?.code ?? 'error'})`;
  console.error(`[verify] ${reportError}: the summary is printed, no report is written`);
}
const plan = V.stepsForTier(opts.tier);
const results = [];
console.error(`[verify] ${opts.tier} tier on ${short} (${branch ?? 'detached HEAD'}): ${plan.length} steps${opts.tier === 'full' ? ' — about 13–15 min on 4 vCPU' : ''}`);
for (const step of plan) {
  const t0 = Date.now();
  let r;
  try {
    r = await STEP_IMPL[step.id]();
  } catch (e) {
    r = blocked(`verify.mjs error: ${e?.message ?? e}`);
  }
  const res = {
    ...step,
    status: r.status,
    reason: redact(r.reason ?? ''),
    command: r.command ?? null,
    tool: r.tool ?? null,
    durationMs: Date.now() - t0,
    ...(r.details ? { details: r.details } : {}),
    ...(r.output ? { output: redact(r.output) } : {}),
  };
  results.push(res);
  console.error(`[verify] ${step.id} ${res.status.padEnd(7)} ${(res.durationMs / 1000).toFixed(1).padStart(6)} s  ${step.title}`);
}

// a full run takes long enough for CI to finish: read it again once if it was not final
if (opts.tier === 'full' && ctx.ciRead && ['in progress', 'none'].includes(ctx.ci.verdict)) {
  const again = await readCi();
  if (!again.error) {
    ctx.ci = again.verdict;
    ctx.warnings.push('CI for HEAD read again at the end of the run');
  }
}

// null when there is no vitest report (no test step in the tier, or the step left none): never "no test skipped" then
let local = V.localVerdict(results, ctx.tests?.skipped ?? null);
const ciLine = plan.some((s) => s.id === 'P2') ? (ctx.ci?.line ?? 'not checked') : 'not checked in the quick tier (npm run verify -- --preflight reads it)';
const durationMs = Date.now() - startedAt.getTime();
const load1End = os.loadavg()[0];
/** The report with a local verdict and the place of its full record: the JSON text and the Markdown summary. */
const render = (verdict, reportPath) => {
  const report = {
    schema: 1,
    tool: 'scripts/verify.mjs',
    tier: opts.tier,
    head: { sha, short, branch },
    startedAt: startedAt.toISOString(),
    durationMs,
    machine: { platform: `${os.platform()}-${os.arch()}`, cpus, load1Start, load1End },
    options: { workers: opts.workers ?? null, fetch: opts.fetch, withRender: opts.withRender },
    tools: Object.fromEntries(Object.entries(ctx.tools).filter(([, v]) => v)),
    steps: results,
    tests: ctx.tests,
    verdicts: {
      local: { verdict: verdict.verdict, exitCode: verdict.exitCode, line: verdict.line },
      ci: { verdict: ctx.ci?.verdict ?? 'not checked', line: ciLine, runs: ctx.ci?.runs ?? [] },
      graphify: {
        verdict: V.GRAPHIFY_NOT_CHECKED,
        line: `${V.GRAPHIFY_NOT_CHECKED} — read the review for ${short} with the review tool; report completed (+ findings), pending or missing, never passed while pending or missing; ${ledgerClause}`,
      },
    },
    warnings: ctx.warnings.map(redact),
    reportPath,
  };
  return { json: redact(JSON.stringify(report, null, 2)), md: redact(V.markdownSummary({ ...report, startedAt: report.startedAt.replace('T', ' ').replace(/\.\d+Z$/, '') })) };
};
let out = render(local, `output/verify/${base}.json`);
if (!reportError)
  try {
    fs.writeFileSync(path.join(outDir, `${base}.json`), out.json + '\n');
    fs.writeFileSync(path.join(outDir, `${base}.md`), out.md);
  } catch (e) {
    reportError = `cannot write output/verify/${base}.json and .md (${e?.code ?? 'error'})`;
  }
if (reportError) {
  // the run leaves no record: the summary still goes to stdout, and it does not claim a pass (exit 2, never 1 for this)
  local = V.withoutReport(local, reportError);
  out = render(local, `not written: ${reportError}`);
}
process.stdout.write(out.md);
console.error(
  reportError ? `[verify] ${reportError} — local ${local.verdict} (exit ${local.exitCode})` : `[verify] report: output/verify/${base}.md and .json — local ${local.verdict} (exit ${local.exitCode})`,
);
process.exit(local.exitCode);
