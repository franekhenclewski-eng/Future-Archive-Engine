/**
 * The verification procedure behind `npm run verify` (scripts/verify.mjs) as pure functions with no I/O, so tests can
 * import them: the step table and its tiers, the three separate verdicts (local, CI for HEAD, Graphify), the
 * classification of GitHub Actions jobs, the audit of a vitest JSON report (failures, timeouts, skipped tests) and of
 * the errors it leaves out, the quick test tier (tests/tiers.json, read by vitest.config.ts) and the path redaction
 * applied to everything a report records. docs/TESTING.md is the inventory these steps implement.
 */
import { isOwnLine, parseVerdict } from './audit-signatures.mjs';
import { graphifyLedgerLine } from './graphify-ledger.mjs';

/**
 * Test tiers: `full` (every file; npm test, npm run check), `quick` (leaves out the heavy files of tests/tiers.json) and
 * `heavy` (those files alone). CI runs `quick` and `heavy` side by side in two jobs, which together are `full`.
 */
export const TEST_TIERS = Object.freeze(['full', 'quick', 'heavy']);

/**
 * Which test files vitest includes, and which it leaves out beside its own defaults, for a test tier (FAE_TEST_TIER):
 * every file for `full` (also when unset or empty), all but the `heavy` files of tests/tiers.json for `quick`, only
 * those for `heavy`. Any other value throws, so a typo cannot quietly run a different set.
 * @param {string | undefined} tier
 * @param {{ heavy: Record<string, string> }} tiers
 * @returns {{ include: string[], exclude: string[] }}
 */
export function testTierFiles(tier, tiers) {
  const t = tier || 'full';
  if (!TEST_TIERS.includes(t)) throw new Error(`FAE_TEST_TIER must be one of ${TEST_TIERS.join(', ')} (or unset), not "${tier}"`);
  const heavy = Object.keys(tiers.heavy);
  return { include: t === 'heavy' ? heavy : ['tests/**/*.test.ts'], exclude: t === 'quick' ? heavy : [] };
}

/** The variables with which git tells a hook, and everything a hook starts, where its repository is. */
const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX'];

/**
 * Takes those variables out of `env`. vitest.config.ts does so before the test workers start: with GIT_DIR set, the
 * `git init` of a test in its temporary directory wrote `core.worktree` into the configuration of this repository.
 *
 * @param {Record<string, string | undefined>} env
 */
export function dropGitLocation(env) {
  for (const name of GIT_LOCATION_VARS) delete env[name];
}

/**
 * What is wrong with tests/tiers.json: every `heavy` key must be a tracked `tests/*.test.ts` file with a reason, so a
 * rename cannot silently move a heavy file into the quick tier (its old name would no longer exclude anything).
 * @param {unknown} tiers
 * @param {string[]} tracked repository-relative paths of tracked files (git ls-files)
 * @returns {string[]}
 */
export function tierProblems(tiers, tracked) {
  const heavy = /** @type {{ heavy?: unknown }} */ (tiers)?.heavy;
  if (!heavy || typeof heavy !== 'object' || Array.isArray(heavy)) return ['tests/tiers.json needs a "heavy" object (file → reason)'];
  const files = new Set(tracked);
  const out = [];
  for (const [file, reason] of Object.entries(heavy)) {
    if (!/^tests\/[^/]+\.test\.ts$/.test(file)) out.push(`${file}: not a tests/*.test.ts path`);
    else if (!files.has(file)) out.push(`${file}: not a tracked file (renamed or deleted? update tests/tiers.json)`);
    if (typeof reason !== 'string' || reason.trim() === '') out.push(`${file}: needs a reason`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Steps

/** Step statuses. Only `pass` is a pass: skipped, blocked and not-run are reported with their reason, never as passed. */
export const STATUSES = Object.freeze(['pass', 'fail', 'skipped', 'blocked', 'not-run']);

/** Verification tiers of `npm run verify`: `--preflight`, `--quick` and the default full run. */
export const TIERS = Object.freeze(['preflight', 'quick', 'full']);

/**
 * The steps in their fixed order. `tiers` maps each tier that runs the step to whether the step is required there
 * (true) or only reported (false). `scope` says which verdict a step feeds: `local` steps make the local verdict;
 * `ci` and `graphify` steps feed their own verdicts; `info` steps only report. `readOnly`: the step writes nothing in
 * the working tree (`git fetch` only updates remote-tracking refs; the vitest steps and the runtime build write caches
 * and git-ignored output, so they are not read-only). Part VI packages add their steps here (docs/TESTING.md).
 */
export const STEPS = Object.freeze(
  [
    { id: 'P1', scope: 'local', readOnly: true, tiers: { preflight: true, quick: false, full: true }, title: 'git: clean tree, HEAD against its upstream and origin/main, worktrees' },
    { id: 'P2', scope: 'ci', readOnly: true, tiers: { preflight: false, full: false }, title: 'CI runs for the HEAD commit (gh api)' },
    { id: 'P3', scope: 'graphify', readOnly: true, tiers: { preflight: false, quick: false, full: false }, title: 'Graphify review for the HEAD commit (agent step)' },
    { id: 'P4', scope: 'info', readOnly: true, tiers: { preflight: false, full: false }, title: 'GitHub settings that guard main (pull requests, rulesets)' },
    { id: 'Q0', scope: 'local', readOnly: true, tiers: { quick: true, full: true }, title: 'environment: Node range, ffmpeg, python3, Blender, Chromium, gitleaks, load' },
    { id: 'Q1', scope: 'local', readOnly: true, tiers: { full: true }, title: 'dependency gate: node scripts/deps-report.mjs --check' },
    { id: 'Q2', scope: 'local', readOnly: true, tiers: { quick: true, full: true }, title: 'typecheck: npm run -s typecheck' },
    { id: 'Q3', scope: 'local', readOnly: true, tiers: { quick: true, full: true }, title: 'format: npm run -s format:check' },
    { id: 'Q4', scope: 'local', readOnly: true, tiers: { full: true }, title: 'engine compatibility: npm run -s fae -- engines' },
    { id: 'Q5', scope: 'local', readOnly: true, tiers: { full: true }, title: 'validate every projects/*/project.json and testbeds/*/project.json' },
    { id: 'D1', scope: 'local', readOnly: false, tiers: { full: true }, title: 'docs fast check: docs, docs-images, repo-hygiene and resources tests' },
    { id: 'F6', scope: 'local', readOnly: false, tiers: { quick: true, full: true }, title: 'vitest (quick tier with --quick, every file otherwise)' },
    { id: 'F7', scope: 'local', readOnly: true, tiers: { quick: true, full: true }, title: 'skipped-test audit of the vitest JSON report' },
    { id: 'F8', scope: 'local', readOnly: false, tiers: { full: true }, title: 'runtime bundle: npm run -s build:runtime' },
    { id: 'F9', scope: 'local', readOnly: false, tiers: { full: false }, title: 'draft still (render smoke test)' },
    { id: 'F10', scope: 'local', readOnly: true, tiers: { full: true }, title: 'runtime dependency advisories: npm audit --omit=dev --audit-level=high' },
    { id: 'F11', scope: 'local', readOnly: true, tiers: { full: true }, title: 'registry signatures: node scripts/audit-signatures.mjs (npm audit signatures)' },
    { id: 'F12', scope: 'local', readOnly: true, tiers: { full: false }, title: 'secret scan: gitleaks over history and tree' },
    { id: 'F13', scope: 'local', readOnly: false, tiers: { full: false }, title: 'draft shot render (--with-render)' },
    {
      id: 'E1',
      scope: 'local',
      readOnly: true,
      tiers: { preflight: true, quick: true, full: true },
      title: 'end guard: HEAD, git status and the content of changed and untracked files as at the start',
    },
  ].map((s) => Object.freeze({ ...s, tiers: Object.freeze(s.tiers) })),
);

/**
 * The steps a tier runs, in the fixed order, with `required` set for that tier.
 * @param {string} tier
 */
export function stepsForTier(tier) {
  if (!TIERS.includes(tier)) throw new Error(`unknown tier: ${tier}`);
  return STEPS.filter((s) => tier in s.tiers).map((s) => ({ id: s.id, title: s.title, scope: s.scope, readOnly: s.readOnly, required: s.tiers[tier] }));
}

/**
 * The docs fast check (step D1, and the command docs/TESTING.md gives for a docs-only change): the tests that read
 * documents, images and tracked files through fs or git, which `npm run test:changed` cannot select.
 */
export const DOCS_FAST_CHECK = Object.freeze(['tests/docs.test.ts', 'tests/docs-images.test.ts', 'tests/repo-hygiene.test.ts', 'tests/resources.test.ts']);

/** Why the render steps do not run (critic amendment to plan R07; Part VI design §17.0/§18). */
export const RENDER_NOT_RUN =
  'not run: a render of ARCHIVE 001–003 writes the tracked projects/<id>/production.json, and no render may run on them; it needs the FAE_PROJECTS_DIR + FAE_OUTPUT_DIR scratch-copy isolation of Part VI WP1 (then on a scratch copy of a testbed). CI integration-render covers the draft still and the draft shot for HEAD.';

/** What the Graphify verdict says: this script cannot read a review; the agent does, with the review tool. */
export const GRAPHIFY_NOT_CHECKED = 'not checked by this script (agent step)';

/** The Graphify review ledger, the record of every review and finding (scripts/graphify.mjs reads the same file). */
export const GRAPHIFY_LEDGER = 'docs/reviews/GRAPHIFY_LEDGER.md';

/**
 * What the Graphify review ledger records for commit `sha`, as one clause for P3's reason and the Graphify verdict line:
 * whether a review of that commit is recorded and how complete its coverage was, with the open claims
 * (scripts/lib/graphify-ledger.mjs, `graphifyLedgerLine`). It reads the ledger text only: no git, no network. It is
 * what the ledger says, never a verdict: a recorded review is not a pass, and a review that is not recorded is named as
 * such. `ledgerText` null (the file could not be read) or a text the parser refuses gives a clause that says so.
 * @param {string | null} ledgerText
 * @param {string} sha
 * @returns {string}
 */
export function graphifyLedgerClause(ledgerText, sha) {
  if (ledgerText === null) return `ledger: ${GRAPHIFY_LEDGER} could not be read`;
  try {
    return graphifyLedgerLine(ledgerText, sha);
  } catch (e) {
    return `ledger: not read (${e instanceof Error ? e.message : String(e)})`;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Arguments

export const USAGE = `usage: npm run verify [-- --preflight | --quick] [--workers N] [--no-fetch] [--with-render]
  --preflight   read-only: git state, HEAD against the remote, worktrees, CI runs for HEAD, GitHub settings
  --quick       inner loop, never a stage-end gate: environment, typecheck, format check, npm run test:quick
  (default)     full run at the end of a stage (13–15 min on 4 vCPU: run it in the background)
  --workers N   vitest --maxWorkers (also FAE_TEST_WORKERS)
  --no-fetch    do not run git fetch first (offline); comparisons use the last fetched refs
  --with-render full tier: ask for the draft shot render; reported as not run until Part VI WP1's scratch isolation exists
exit 0 local pass, 1 local fail, 2 incomplete (also when verify could not run: not a git checkout, an error of the
script itself; or could not write the report of a run that would have passed), 64 usage error, 129/130/143
interrupted; reports in output/verify/`;

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @returns {{ tier: 'preflight' | 'quick' | 'full', workers: number | undefined, fetch: boolean, withRender: boolean, help: boolean }}
 */
export function parseArgs(argv, env = {}) {
  /** @type {{ tier: any, workers: any, fetch: boolean, withRender: boolean, help: boolean }} */
  const o = { tier: 'full', workers: undefined, fetch: true, withRender: false, help: false };
  let tierSet = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--preflight' || a === '--quick') {
      if (tierSet) throw new Error('--preflight and --quick exclude each other');
      o.tier = a.slice(2);
      tierSet = true;
    } else if (a === '--workers') o.workers = argv[++i] ?? '';
    else if (a.startsWith('--workers=')) o.workers = a.slice('--workers='.length);
    else if (a === '--no-fetch') o.fetch = false;
    else if (a === '--with-render') o.withRender = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (o.withRender && o.tier !== 'full') throw new Error('--with-render belongs to the full tier, not --' + o.tier);
  // an explicit --workers must carry a value ("--workers" at the end or "--workers=" is a usage error); an empty
  // FAE_TEST_WORKERS means unset
  const w = o.workers ?? env.FAE_TEST_WORKERS;
  if (o.workers !== undefined || (w !== undefined && w !== '')) {
    if (!/^[1-9]\d*$/.test(String(w))) throw new Error(`--workers / FAE_TEST_WORKERS must be a positive integer, not "${w}"`);
    o.workers = Number(w);
  } else o.workers = undefined;
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// Verdicts

/**
 * Why a command did not run to a result, or null when it did (it exited with a code of its own). A step whose command
 * was not found, ran past its limit or was ended by a signal says nothing about the code under test: it is blocked
 * with this reason, so the verdict is incomplete, never a fail and never a pass.
 * @param {{ code: number | null, missing?: boolean, timedOut?: boolean, signal?: string | null }} r a result of run()
 *   (scripts/lib/verify-run.mjs)
 * @param {string} what the command, as the reason names it
 * @param {number} timeoutMin the limit it ran under, in minutes
 * @returns {string | null}
 */
export function unfinished(r, what, timeoutMin) {
  if (r.missing) return `${what} not found`;
  if (r.timedOut) return `${what} timed out after ${timeoutMin} min`;
  if (r.code === null) return `${what} was ended by ${r.signal ?? 'a signal'} before it finished`;
  return null;
}

/** The step whose vitest JSON report lists the tests that ran, failed and were skipped. */
const TEST_STEP = 'F6';

/** Exit codes of the local verdict. */
export const EXIT = Object.freeze({ pass: 0, fail: 1, incomplete: 2 });

/**
 * The local verdict: `fail` if any local step failed (required or not: a failure is never hidden); `incomplete` if a
 * required local step was skipped, blocked or not run; `pass` otherwise. CI and Graphify have their own verdicts and
 * never change this one. Skipped tests are listed in the line, never counted as passed; when the test step (F6) was
 * planned and left no report, the line says so and never "no test skipped".
 * @param {{ id: string, scope: string, required: boolean, status: string, reason?: string }[]} results
 * @param {{ file: string, name: string }[] | null} [skippedTests] the skipped tests of the vitest report; null when
 *   there is no report: no test step in the tier (preflight), or the test step did not produce one
 * @returns {{ verdict: 'pass' | 'fail' | 'incomplete', exitCode: number, line: string }}
 */
export function localVerdict(results, skippedTests = null) {
  const local = results.filter((r) => r.scope === 'local');
  for (const r of local) if (!STATUSES.includes(r.status)) throw new Error(`step ${r.id}: unknown status ${r.status}`);
  const failed = local.filter((r) => r.status === 'fail');
  const open = local.filter((r) => r.required && r.status !== 'pass' && r.status !== 'fail');
  const verdict = failed.length ? 'fail' : open.length ? 'incomplete' : 'pass';
  const parts = [];
  if (failed.length) parts.push(`failed: ${failed.map((r) => r.id).join(', ')}`);
  if (open.length) parts.push(`required but ${open.map((r) => `${r.id} ${r.status}`).join(', ')}`);
  if (skippedTests?.length) parts.push(`${skippedTests.length} test${skippedTests.length === 1 ? '' : 's'} skipped: ${skippedTests.map((t) => `${t.file} › ${t.name}`).join('; ')}`);
  else if (skippedTests) parts.push('no test skipped');
  else for (const r of local.filter((x) => x.id === TEST_STEP)) parts.push(`no test report (${r.id} ${r.status})`);
  if (!parts.length) parts.push('every required step passed');
  return { verdict, exitCode: EXIT[verdict], line: `${verdict} — ${parts.join('; ')}` };
}

/**
 * The local verdict of a run whose report could not be written. Exit 1 means "a check failed" and nothing else: a run
 * that leaves no record is incomplete (exit 2) when it would have passed, and a failure stays a failure.
 * @param {{ verdict: 'pass' | 'fail' | 'incomplete', exitCode: number, line: string }} local localVerdict's result
 * @param {string | null} error why the report was not written; null when it was
 */
export function withoutReport(local, error) {
  if (!error) return local;
  const line = `${local.line}; the report was not written (${error})`;
  return local.verdict === 'pass' ? { verdict: 'incomplete', exitCode: EXIT.incomplete, line: `incomplete — ${line.replace(/^pass — /, '')}` } : { ...local, line };
}

/** Required CI jobs (ci.yml job ids). `draft-film` is dispatch-only: skipped there is neither a pass nor required. */
export const REQUIRED_CI_JOBS = Object.freeze(['static-and-unit', 'unit-heavy', 'integration-render', 'secret-scan']);

/**
 * One GitHub Actions job: success | failure | in progress | skipped | cancelled | blocked (not started) | <conclusion>.
 * A failed job that executed no step never started (for example an Actions billing block): it says nothing about the
 * code, so it is "blocked (not started)", not a failure.
 * @param {{ status?: string, conclusion?: string | null, steps?: { conclusion?: string | null }[] }} job
 */
export function classifyJob(job) {
  if (job.status !== 'completed') return 'in progress';
  const executed = (job.steps ?? []).filter((s) => s.conclusion && s.conclusion !== 'skipped').length;
  switch (job.conclusion) {
    case 'success':
      return 'success';
    case 'skipped':
      return 'skipped';
    case 'cancelled':
      return 'cancelled';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return executed === 0 ? 'blocked (not started)' : 'failure';
    default:
      return job.conclusion ?? 'unknown';
  }
}

/**
 * The runs of .github/workflows/ci.yml for a commit, per event (sorted by event name) and in the order in which they
 * may decide the CI verdict: the runs of the current branch first, then the runs of other branches, each newest first.
 * The same commit can be on several branches, and each branch has its own runs (and its own cancellations: ci.yml
 * cancels a branch's run in progress when that branch is pushed again).
 * @template {{ id: number, path?: string, name?: string, event: string, created_at: string, head_branch?: string | null }} R
 * @param {R[]} runs
 * @param {string | null} [branch] the current branch; null (a detached HEAD) prefers none
 * @returns {R[][]}
 */
export function ciCandidates(runs, branch = null) {
  const ci = runs.filter((r) => (r.path ?? '').replace(/@.*$/, '') === '.github/workflows/ci.yml' || (!r.path && r.name === 'ci'));
  const own = (r) => (branch !== null && r.head_branch === branch ? 0 : 1);
  const byEvent = new Map();
  for (const r of ci) byEvent.set(r.event, [...(byEvent.get(r.event) ?? []), r]);
  return [...byEvent.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((event) => byEvent.get(event).sort((a, b) => own(a) - own(b) || (a.created_at === b.created_at ? b.id - a.id : a.created_at < b.created_at ? 1 : -1)));
}

/**
 * Did a completed run end with no result for any required job: at least one was cancelled and none succeeded or
 * failed (the jobs that needed a cancelled one are skipped)? Such a run says nothing about the code.
 * @param {{ status: string, jobs: { name: string, status?: string, conclusion?: string | null, steps?: object[] }[] }} run
 */
export function ciNoResult(run) {
  if (run.status !== 'completed') return false;
  const states = REQUIRED_CI_JOBS.map((name) => {
    const job = run.jobs.find((j) => j.name === name);
    return job ? classifyJob(job) : 'missing';
  });
  return states.includes('cancelled') && states.every((s) => s === 'cancelled' || s === 'skipped' || s === 'missing');
}

/**
 * The CI verdict for the HEAD commit from the runs of .github/workflows/ci.yml for it: one run per event (push and
 * pull_request test different things), the first of ciCandidates that has a result (ciNoResult), so a run that was
 * cancelled before any required job ran never hides another run of the same commit; with no such run, the first.
 * failure > blocked > in progress > incomplete (a required job skipped, cancelled or missing) > success; `none` when
 * no CI run exists for HEAD.
 * @param {{ id: number, path?: string, name?: string, event: string, status: string, created_at: string, head_branch?: string | null, jobs: { name: string, status?: string, conclusion?: string | null, steps?: object[] }[] }[]} runs
 * @param {string | null} [branch] the current branch: its runs are preferred
 * @returns {{ verdict: 'success' | 'failure' | 'blocked' | 'in progress' | 'incomplete' | 'none', line: string, runs: { id: number, event: string, jobs: Record<string, string> }[] }}
 */
export function ciVerdict(runs, branch = null) {
  const picked = ciCandidates(runs, branch).map((pool) => pool.find((r) => !ciNoResult(r)) ?? pool[0]);
  if (!picked.length) return { verdict: 'none', line: 'none — no CI run for this commit (not pushed, or the workflow has not started)', runs: [] };
  const states = [];
  const summary = picked.map((r) => {
    /** @type {Record<string, string>} */
    const jobs = {};
    for (const j of r.jobs) jobs[j.name] = classifyJob(j);
    for (const name of REQUIRED_CI_JOBS) states.push(jobs[name] ?? (r.status === 'completed' ? 'missing' : 'in progress'));
    return { id: r.id, event: r.event, jobs };
  });
  const verdict = states.includes('failure')
    ? 'failure'
    : states.includes('blocked (not started)')
      ? 'blocked'
      : states.includes('in progress')
        ? 'in progress'
        : states.every((s) => s === 'success')
          ? 'success'
          : 'incomplete';
  const runText = summary
    .map(
      (r) =>
        `run ${r.id} (${r.event}): ${[...REQUIRED_CI_JOBS, ...Object.keys(r.jobs).filter((n) => !REQUIRED_CI_JOBS.includes(n))].map((n) => `${n} ${r.jobs[n] ?? 'missing'}${REQUIRED_CI_JOBS.includes(n) ? '' : ' (not required)'}`).join(', ')}`,
    )
    .join('; ');
  return { verdict, line: `${verdict} — ${runText}`, runs: summary };
}

// ---------------------------------------------------------------------------------------------------------------------
// The vitest JSON report

const TIMEOUT = /\b(Test|Hook) timed out in \d+ms/;
/** Did this failed test fail by timeouts alone? Every one of its failure messages is a test or hook timeout. */
const timedOutOnly = (t) => t.failures.length > 0 && t.failures.every((m) => TIMEOUT.test(m));

/** How to enable the skipped tests of a file (docs/TESTING.md); a file not listed: read its skip condition. */
export const SKIP_HINTS = Object.freeze({
  'tests/cycles-blender5.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh); two tests also need the MakeHuman assets (scripts/fetch-makehuman.sh)',
  'tests/face-corrections-blender.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh)',
  'tests/cycles-abort-blender.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh), the MakeHuman assets (scripts/fetch-makehuman.sh) and ffmpeg',
  'tests/character-production-blender.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh) and the MakeHuman assets (scripts/fetch-makehuman.sh)',
  'tests/character-sequence-blender.test.ts':
    'needs Blender 5.0.1 (scripts/setup-blender.sh); the heavy test also Chromium (npx playwright install chromium) and the MakeHuman assets (scripts/fetch-makehuman.sh)',
  'tests/appearance-delete-verts.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh) and the MakeHuman assets with shoes06 (scripts/fetch-makehuman.sh --appearance)',
  'tests/cycles-acting-blender.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh) and the MakeHuman assets (scripts/fetch-makehuman.sh)',
  'tests/cycles-locomotion-blender.test.ts': 'needs Blender 5.0.1 (scripts/setup-blender.sh) and the MakeHuman assets (scripts/fetch-makehuman.sh)',
  'tests/voice.test.ts': 'needs the local speech models: npm run fae -- models fetch',
  'tests/dir-lock.test.ts': 'Linux only (/proc/self/ns/pid)',
  'tests/head-export-import.test.ts': 'needs python3',
  'tests/interaction.test.ts': 'needs the MakeHuman skeleton in assets/cache/makehuman (scripts/fetch-makehuman.sh)',
  'tests/deformation-c10.test.ts': 'needs a rig export under output/_deformation/<id>/rig (Blender export)',
  'tests/deformation-skinning.test.ts': 'needs a rig export under output/_deformation/<id>/rig (Blender export)',
  'tests/physics-garment-regressions.test.ts': 'needs the output/_physics/dressed exports named in the describe title',
  'tests/gltf-import.test.ts': 'needs the dressed character export the test names under output/_characters',
});

/**
 * Tests behind a tool that a stage may change. When the change set since origin/main touches `sources`, or one of the
 * `tests` files itself, and a test of `tests` was skipped, the skip blocks a local pass: the changed code was not
 * exercised. Part VI adds Chromium here.
 */
export const GATES = Object.freeze([
  {
    id: 'blender',
    tests: [
      'tests/cycles-blender5.test.ts',
      'tests/face-corrections-blender.test.ts',
      'tests/cycles-abort-blender.test.ts',
      'tests/character-production-blender.test.ts',
      'tests/character-sequence-blender.test.ts',
      'tests/appearance-delete-verts.test.ts',
      'tests/cycles-acting-blender.test.ts',
      'tests/cycles-locomotion-blender.test.ts',
    ],
    // the whole Cycles backend drives Blender: blender.ts finds and starts it (findBlender decides whether these skip).
    // Outside it: the scene contract the tests import (cycles-blender5 directly, others through src/core/config.ts), the
    // character library (through src/engines/cycles/contract.ts), the hybrid testbed's spec that cycles-blender5,
    // cycles-abort-blender and character-sequence-blender render (projectDir reads projects/<id> first, then
    // testbeds/<id>), and config/render.json, which all of them read: its cycles.blender is a Blender findBlender tries,
    // and cycles-blender5 renders with its draft profile. Then what the tests run to start the generation Blender, the
    // body, dressing and character stages of the pipeline (character-production-blender, appearance-delete-verts) with the
    // generated-body testbed and its two body specs, and the character-sequence command. cycles-locomotion-blender walks
    // and seats its characters in the tablet-grip and seated-posture testbeds. The other files the tests import are not
    // listed: there is no import-closure rule.
    sources:
      /^(src\/engines\/cycles\/|poc\/|scripts\/setup-blender\.sh$|config\/(blender|render)\.json$|src\/core\/scene-contract\.ts$|src\/engines\/character\/characters\.ts$|src\/pipeline\/(appearance|body-generation|character-production|generated-bodies)\.ts$|src\/cli\/character-sequence\.ts$|config\/characters\/testbed\/testbed-(operator-athletic|security-heavy)\.json$|(projects|testbeds)\/testbed-(hybrid-control|generated-body|tablet-grip|seated-posture)\/project\.json$)|\.py$/,
    enable: 'scripts/setup-blender.sh (Blender 5.0.1); the MakeHuman assets too (scripts/fetch-makehuman.sh, or in a worktree FAE_MAKEHUMAN_DIR=<main checkout>/assets/cache/makehuman)',
  },
]);

/** A path made repository-relative ("/abs/repo/tests/x.test.ts" → "tests/x.test.ts"). */
export function relativeTo(root, file) {
  const r = root.replace(/\/+$/, '') + '/';
  return file.startsWith(r) ? file.slice(r.length) : file;
}

/** The vitest reporter (repository-relative) that writes the errors vitest's JSON report leaves out (step F6). */
export const VITEST_ERRORS_REPORTER = 'scripts/lib/vitest-errors-reporter.mjs';

/** The environment variable that names the file VITEST_ERRORS_REPORTER writes. */
export const VITEST_ERRORS_ENV = 'FAE_VITEST_ERRORS_FILE';

/**
 * The vitest arguments and environment of step F6's run (scripts/verify.mjs): the default reporter for the log, the
 * JSON report in `outFile`, and VITEST_ERRORS_REPORTER, which writes the errors the JSON report leaves out to
 * `errorsFile` (`outFile` with `.errors.json` for `.json`).
 * @param {string} root the repository root (absolute): the reporter is loaded from there
 * @param {string} outFile the JSON report (absolute)
 * @param {string[]} [extra] further vitest arguments (--maxWorkers, test files)
 * @returns {{ args: string[], env: Record<string, string>, errorsFile: string }}
 */
export function vitestRunArgs(root, outFile, extra = []) {
  const errorsFile = outFile.replace(/\.json$/, '') + '.errors.json';
  return {
    args: ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${outFile}`, `--reporter=${root.replace(/\/+$/, '')}/${VITEST_ERRORS_REPORTER}`, ...extra],
    env: { [VITEST_ERRORS_ENV]: errorsFile },
    errorsFile,
  };
}

/**
 * The errors of a vitest run that its JSON report leaves out, from vitest's reporter API (`onTestRunEnd(testModules,
 * unhandledErrors, reason)`; VITEST_ERRORS_REPORTER writes them). vitest 5.1.2's JSON report keeps only the first
 * error of a file itself: the errors of a describe block (its `beforeAll` or `afterAll` hook throws or times out) and
 * the unhandled errors and rejections leave no trace there. Each error is kept as its stack, or else its message.
 * @param {ReadonlyArray<{ moduleId: string, children: { allSuites(): Iterable<any> } }>} testModules
 * @param {ReadonlyArray<any>} [unhandledErrors]
 * @param {string | null} [reason] how vitest says the run ended: passed, failed or interrupted
 * @returns {{ reason: string | null, suites: { file: string, suite: string, error: string }[], unhandled: { file: string | null, type: string, error: string }[] }}
 */
export function vitestRunErrors(testModules, unhandledErrors = [], reason = null) {
  const text = (e) => String(e?.stack || e?.message || e?.name || 'unknown error');
  const suites = [];
  for (const m of testModules)
    for (const s of m.children.allSuites()) {
      const names = [];
      for (let p = s; p?.type === 'suite'; p = p.parent) names.unshift(p.name);
      for (const e of s.errors()) suites.push({ file: m.moduleId, suite: names.join(' › '), error: text(e) });
    }
  // vitest names the test file that was running when the error came (it need not have been thrown by that file)
  const unhandled = unhandledErrors.map((e) => ({ file: e?.VITEST_TEST_PATH ?? null, type: String(e?.type ?? 'Unhandled Error'), error: text(e) }));
  return { reason, suites, unhandled };
}

/**
 * Failures, timeouts and skipped tests of a vitest JSON report (`--reporter=json`). Only status `passed` counts as
 * passed; skipped, pending, todo and disabled tests are listed with a hint for enabling them. An error of the file
 * itself (vitest's `message` for the file: a top-level `beforeAll` or `afterAll` hook, a collection error) is a file
 * error, also when tests of the file failed too, so a failure with one is never timeout-only. So are the errors the
 * JSON report leaves out (`runErrors`, from VITEST_ERRORS_REPORTER for the same run): an error of a describe block's
 * own hook, and an unhandled error or rejection (listed under the test file vitest names for it).
 * A failed test counts as a timeout only when every one of its failure messages is a test or hook timeout: one that
 * timed out and also failed otherwise (its `afterEach` hook threw, a soft assertion failed) is an ordinary failure.
 * @param {{ success?: boolean, testResults?: { name: string, status: string, message?: string, assertionResults?: { ancestorTitles?: string[], title: string, status: string, failureMessages?: string[] }[] }[] }} report
 * @param {string} root
 * @param {ReturnType<typeof vitestRunErrors> | null} [runErrors] null (or malformed) when that reporter wrote no
 *   readable report: a file error, since the step then has no record of the errors outside tests; omitted for a run
 *   without that reporter (the re-run alone, which its exit code judges)
 */
export function vitestAudit(report, root, runErrors) {
  const tests = [];
  const fileErrors = [];
  for (const f of report.testResults ?? []) {
    const file = relativeTo(root, f.name);
    const asserts = f.assertionResults ?? [];
    const message = String(f.message ?? '');
    if (f.status === 'failed' && (message !== '' || !asserts.some((a) => a.status === 'failed'))) fileErrors.push({ file, message: message.split('\n')[0] });
    for (const a of asserts)
      tests.push({ file, name: [...(a.ancestorTitles ?? []), a.title].join(' › '), status: a.status, failures: (a.failureMessages ?? []).map(String), failure: (a.failureMessages ?? []).join('\n') });
  }
  if (runErrors !== undefined) {
    if (!Array.isArray(runErrors?.suites) || !Array.isArray(runErrors?.unhandled))
      fileErrors.push({ file: VITEST_ERRORS_REPORTER, message: 'no readable report of the errors outside tests (describe-level hooks, unhandled errors)' });
    else {
      for (const s of runErrors.suites) fileErrors.push({ file: relativeTo(root, String(s.file)), message: `describe "${s.suite}": ${String(s.error).split('\n')[0]}` });
      for (const u of runErrors.unhandled) fileErrors.push({ file: u.file ? relativeTo(root, String(u.file)) : '(no test file)', message: `${u.type}: ${String(u.error).split('\n')[0]}` });
    }
  }
  const failed = tests.filter((t) => t.status === 'failed');
  const skipped = tests
    .filter((t) => ['skipped', 'pending', 'todo', 'disabled'].includes(t.status))
    .map((t) => ({ file: t.file, name: t.name, hint: SKIP_HINTS[t.file] ?? 'see the skip condition in the test file' }));
  return {
    files: (report.testResults ?? []).length,
    total: tests.length,
    passed: tests.filter((t) => t.status === 'passed').length,
    failed: failed.map((t) => ({ file: t.file, name: t.name, timeout: timedOutOnly(t), message: t.failure.split('\n')[0] })),
    skipped,
    fileErrors,
    timeoutOnly: failed.length > 0 && fileErrors.length === 0 && failed.every(timedOutOnly),
  };
}

/**
 * The signal named by the exit code of a vitest that an outside SIGHUP, SIGINT or SIGTERM ended, or null: vitest's
 * own handler exits 128 + the signal's number (130, 143) without writing its JSON report, and a shell reports a
 * SIGHUP as 129.
 * @param {number | null} exitCode
 */
const signalExit = (exitCode) => ({ 129: 'SIGHUP', 130: 'SIGINT', 143: 'SIGTERM' })[exitCode ?? -1] ?? null;

/**
 * The status of a vitest step. A failure that is only timeouts may be re-run once alone (--maxWorkers=1); if it then
 * passes it is "timeout-under-load": blocked, so the verdict is incomplete, never pass. A re-run that did not run to a
 * result (`unfinished`) settles nothing either way: blocked too, never "failed again". So does a run with no exit
 * code, the first or the re-run (null: a signal ended it, as `unfinished` reads run()'s result): blocked, whatever its
 * report says, also when the caller gave the re-run no `unfinished` reason; and a run that exited 129, 130 or 143
 * (`signalExit`: an outside signal ended it) with no JSON report or with one that shows no failure (the signal came
 * after the report was written: nothing failed, but the run did not finish). A report that shows a failure is a fail
 * whatever the exit code, and any other exit with no report is a fail.
 * @param {number | null} exitCode
 * @param {ReturnType<typeof vitestAudit> | null} audit
 * @param {{ exitCode: number | null, audit: ReturnType<typeof vitestAudit> | null, unfinished?: string | null } | null} [rerun]
 * @returns {{ status: 'pass' | 'fail' | 'blocked', reason: string }}
 */
export function testStepStatus(exitCode, audit, rerun = null) {
  if (exitCode === null) return { status: 'blocked', reason: 'vitest was ended by a signal before it finished (no exit code)' };
  if (!audit && signalExit(exitCode)) return { status: 'blocked', reason: `vitest was ended by ${signalExit(exitCode)} before it finished (exit ${exitCode}, no JSON report)` };
  if (!audit) return { status: 'fail', reason: `no JSON report (vitest exit ${exitCode})` };
  const counts = `${audit.files} files, ${audit.passed} passed, ${audit.failed.length} failed, ${audit.skipped.length} skipped`;
  if (exitCode === 0 && audit.failed.length === 0 && audit.fileErrors.length === 0) return { status: 'pass', reason: counts };
  if (audit.failed.length === 0 && audit.fileErrors.length === 0 && signalExit(exitCode))
    return { status: 'blocked', reason: `vitest was ended by ${signalExit(exitCode)} after a report with no failure (exit ${exitCode}): it did not finish; ${counts}` };
  if (audit.failed.length === 0 && audit.fileErrors.length === 0) return { status: 'fail', reason: `vitest exit ${exitCode} with no failed test (an unhandled error?); ${counts}` };
  const names = [...audit.fileErrors.map((e) => `${e.file}: ${e.message}`), ...audit.failed.map((t) => `${t.file} › ${t.name}${t.timeout ? ' (timeout)' : ''}`)];
  if (audit.timeoutOnly && rerun) {
    const noResult =
      rerun.unfinished ||
      (rerun.exitCode === null ? 'the re-run was ended by a signal before it finished' : null) ||
      (!rerun.audit && signalExit(rerun.exitCode) ? `the re-run was ended by ${signalExit(rerun.exitCode)} before it finished (exit ${rerun.exitCode}, no JSON report)` : null) ||
      (rerun.audit && rerun.audit.failed.length === 0 && rerun.audit.fileErrors.length === 0 && signalExit(rerun.exitCode)
        ? `the re-run was ended by ${signalExit(rerun.exitCode)} after a report with no failure (exit ${rerun.exitCode})`
        : null);
    if (noResult) return { status: 'blocked', reason: `timed out, and the re-run alone gave no result (${noResult}): ${names.join('; ')}; ${counts}` };
    const ok = rerun.exitCode === 0 && rerun.audit !== null && rerun.audit.failed.length === 0 && rerun.audit.fileErrors.length === 0;
    if (ok)
      return {
        status: 'blocked',
        reason: `timeout-under-load: ${audit.failed.length} test(s) timed out under load and passed when re-run alone with --maxWorkers=1 (not a pass): ${names.join('; ')}; ${counts}`,
      };
    // a re-run that wrote no report taught nothing: still a fail, as a first run with no report is, but never "failed again"
    if (!rerun.audit) return { status: 'fail', reason: `timed out, and the re-run alone wrote no JSON report (vitest exit ${rerun.exitCode}): ${names.join('; ')}; ${counts}` };
    return { status: 'fail', reason: `timed out, and failed again when re-run alone: ${names.join('; ')}; ${counts}` };
  }
  return { status: 'fail', reason: `${names.join('; ')}; ${counts}` };
}

/**
 * Gated tests that must not be skipped because the change set touches their code (GATES).
 * @param {{ file: string, name: string }[]} skipped
 * @param {string[]} changedFiles repository-relative files changed since the merge base with origin/main
 */
export function gatedSkips(skipped, changedFiles) {
  const out = [];
  for (const g of GATES) {
    // a gated test file is the gate's code too: a change to it is exercised only when the test runs
    const touched = changedFiles.filter((f) => g.sources.test(f) || g.tests.includes(f));
    const tests = skipped.filter((t) => g.tests.includes(t.file));
    if (touched.length && tests.length) out.push({ gate: g.id, enable: g.enable, touched, tests });
  }
  return out;
}

/**
 * F7, the skip audit. With the change set known, a skipped gated test whose gate's code changed blocks a pass. With it
 * unknown (`changedFiles` null: no origin/main to compare with), any skipped gated test blocks a pass, since no change
 * to its code can be ruled out; a pass then claims only that no skipped test is gated.
 * @param {{ file: string, name: string }[]} skipped
 * @param {string[] | null} changedFiles repository-relative files changed since origin/main; null when unknown
 * @param {string} tier
 * @returns {{ status: 'pass' | 'blocked', reason: string }}
 */
export function skipAudit(skipped, changedFiles, tier) {
  const reasons =
    changedFiles === null
      ? GATES.map((g) => ({ g, tests: skipped.filter((t) => g.tests.includes(t.file)) }))
          .filter((x) => x.tests.length)
          .map(
            ({ g, tests }) =>
              `no origin/main to compare with, so a change to ${g.id} code cannot be ruled out, and ${tests.length} of its gated tests were skipped: fetch origin/main, or enable them with ${g.enable}`,
          )
      : gatedSkips(skipped, changedFiles).map(
          (g) =>
            `${g.gate} code changed since origin/main (${g.touched.slice(0, 3).join(', ')}${g.touched.length > 3 ? ', …' : ''}) and ${g.tests.length} of its gated tests were skipped: enable with ${g.enable}`,
        );
  if (reasons.length) return { status: 'blocked', reason: reasons.join('; ') };
  const n = skipped.length;
  const none = changedFiles === null ? 'none is a gated test (no origin/main to compare with)' : 'none is gated by a change in this branch';
  // the quick tier never runs the heavy files of tests/tiers.json, the Blender-gated ones among them: say so
  const notRun = tier === 'quick' ? '; the quick tier leaves out the heavy files of tests/tiers.json, so the Blender-gated tests did not run at all' : '';
  return { status: 'pass', reason: `${n ? `${n} skipped test(s) listed below with how to enable them; ${none}` : 'no test skipped'}${notRun}` };
}

// ---------------------------------------------------------------------------------------------------------------------
// git and environment

/**
 * Does a Node version satisfy a ">=MAJOR[.MINOR[.PATCH]]" range (the form package.json engines.node uses)?
 * @returns {boolean | null} null for a range in any other form
 */
export function nodeSatisfies(version, range) {
  const m = /^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(range).trim());
  if (!m) return null;
  const v = String(version).replace(/^v/, '').split('.').map(Number);
  const w = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  return (v[0] - w[0] || v[1] - w[1] || v[2] - w[2]) >= 0;
}

/**
 * "owner/name" of a GitHub remote URL (https, ssh, scp-like, or a local git proxy's /git/<owner>/<name> path); null
 * otherwise. The URL itself is never recorded (it may carry credentials). The host must be github.com itself, not a
 * host whose name ends in it (notgithub.com) or a path that contains it (example.com/github.com/…), and a git proxy's
 * host must be the loopback address (127.0.0.1, localhost, [::1]): another server's /git/ path is not a GitHub one.
 */
export function githubRepo(url) {
  const s = String(url ?? '').trim();
  const m =
    /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com\/|(?:[^@/:]+@)?github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(s) ??
    /^https?:\/\/(?:[^@/]+@)?(?:127(?:\.\d{1,3}){3}|localhost|\[::1\])(?::\d+)?\/git\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(s);
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * The fields of NUL-separated git output (`-z`). Only that form gives a path as it is on disk: without `-z` git puts a
 * name with a non-ASCII character, a double quote or a backslash in quotes with octal escapes (and `git status` one
 * with a space too), and such a string names no file and matches no path rule. Never trim the output either: the
 * first status entry starts with a space when its file is not staged.
 */
export function nulFields(text) {
  return String(text)
    .split('\0')
    .filter((f) => f !== '');
}

/** `git status` for the helpers below: every entry ends in NUL, and a rename or copy has its original path in a field of its own. */
export const GIT_STATUS_ARGS = Object.freeze(['status', '--porcelain=v1', '-z', '--untracked-files=normal']);

/**
 * `git diff` listing every path that differs between two commits. `--no-renames` lists a moved file as a deletion and
 * an addition: with rename detection (git's default) only its new path is listed.
 */
export const gitDiffNamesArgs = (from, to = 'HEAD') => ['diff', '--name-only', '--no-renames', '-z', from, to];

/**
 * The entries of `git status --porcelain=v1 -z` (GIT_STATUS_ARGS).
 * @returns {{ xy: string, path: string, from: string | null }[]} `from`: the original path of a rename or copy
 */
export function porcelainRecords(text) {
  const fields = nulFields(text);
  const out = [];
  for (let i = 0; i < fields.length; i++) {
    const xy = fields[i].slice(0, 2);
    const entry = fields[i].slice(3);
    out.push({ xy, path: entry, from: /[RC]/.test(xy) ? (fields[++i] ?? null) : null });
  }
  return out;
}

/** The entries of `git status --porcelain=v1 -z` as git prints them without `-z` ("XY path", "XY original -> path"), with the real paths; sorted. */
export function porcelainEntries(text) {
  return porcelainRecords(text)
    .map((r) => `${r.xy} ${r.from === null ? r.path : `${r.from} -> ${r.path}`}`)
    .sort();
}

/** Every path `git status --porcelain=v1 -z` names: both paths of a rename or copy. */
export function porcelainPaths(text) {
  return porcelainRecords(text).flatMap((r) => (r.from === null ? [r.path] : [r.path, r.from]));
}

/**
 * The change set F7 compares with GATES: every path a commit since the merge base touched and every path with a local
 * change.
 * @param {string} diffNames output of `git diff` with gitDiffNamesArgs(<merge base>)
 * @param {string} status output of `git status` with GIT_STATUS_ARGS
 */
export function changeSet(diffNames, status) {
  return [...new Set([...nulFields(diffNames), ...porcelainPaths(status)])];
}

/** `git ls-files` for the end guard: every untracked file that is not ignored, also inside an untracked directory (which `git status` lists as one entry). */
export const GIT_UNTRACKED_FILES_ARGS = Object.freeze(['ls-files', '-z', '-o', '--exclude-standard']);

/** The staged changes with their blob ids, for the end guard: staging other content leaves the status letters as they were. */
export const GIT_STAGED_ARGS = Object.freeze(['diff-index', '--cached', '--no-abbrev', '-z', 'HEAD']);

/**
 * The end guard: nothing may have changed while verification ran. Given the status entries alone (two arrays), it
 * compares those. Given the state at the start and at the end, it also fails on:
 * - a moved HEAD (a commit, checkout or reset meanwhile: the steps did not all run on the commit the report names);
 * - other content in a file that was already modified or untracked, whose status entry stays as it was, and a new
 *   file inside an untracked directory (`content`: a fingerprint per changed or untracked file);
 * - other staged content (`index`).
 * What it cannot see: a git-ignored file (the steps write under output/), a change that was undone before the end, a
 * file compared by size and time only (fingerprints of scripts/lib/verify-run.mjs: over 16 MiB), and the inside of a
 * nested repository.
 * What git could not tell at one end (`unread`: "git status", "git ls-files", …) is not compared: the status entries
 * only when `git status` was read at both ends, the content only of the files fingerprinted at both. A pass then
 * says only that no difference was seen (E1 reports it as blocked).
 * @param {string[] | { porcelain: string[], head?: string | null, index?: string | null, content?: Record<string, string>, unread?: string[] }} start
 *   porcelainEntries at the start, or the whole state
 * @param {string[] | { porcelain: string[], head?: string | null, index?: string | null, content?: Record<string, string>, unread?: string[] }} end
 *   the same at the end; its `content` covers the files of the start too
 * @returns {{ status: 'pass' | 'fail', reason: string, added: string[], removed: string[], changed: string[], headMoved: boolean }}
 */
export function endGuard(start, end) {
  const s = Array.isArray(start) ? { porcelain: start } : start;
  const e = Array.isArray(end) ? { porcelain: end } : end;
  const unread = [...(s.unread ?? []), ...(e.unread ?? [])];
  // a failed `git status` gives no entries: unknown, not gone
  const sp = unread.includes('git status') ? [] : s.porcelain;
  const ep = unread.includes('git status') ? [] : e.porcelain;
  const a = new Set(sp);
  const b = new Set(ep);
  const added = ep.filter((l) => !a.has(l));
  const removed = sp.filter((l) => !b.has(l));
  const headMoved = Boolean(s.head && e.head && s.head !== e.head);
  const before = s.content ?? {};
  // with a list that git could not give at one end, the two ends fingerprinted different sets of files
  const after = unread.length ? Object.fromEntries(Object.entries(e.content ?? {}).filter(([p]) => p in before)) : (e.content ?? {});
  // a file with a new status entry is named by that entry ("now …"): not once more here
  const named = added.map((l) => l.slice(3));
  const inNewEntry = (p) => named.some((n) => n === p || (n.endsWith('/') && p.startsWith(n)) || n.endsWith(` -> ${p}`) || n.startsWith(`${p} -> `));
  const changed = Object.keys(after)
    .filter((p) => (p in before ? before[p] !== after[p] : !inNewEntry(p)))
    .sort();
  const staged = s.index != null && e.index != null && s.index !== e.index;
  const short = (sha) => String(sha).slice(0, 7);
  const tree = [
    ...added.map((l) => `now "${l}"`),
    ...removed.map((l) => `was "${l}"`),
    ...(changed.length ? [`other content in ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}`] : []),
    ...(staged && !headMoved ? ['other staged content'] : []),
  ];
  const problems = [
    ...(headMoved ? [`HEAD moved from ${short(s.head)} to ${short(e.head)} while verification ran: its steps did not all run on the commit this report names`] : []),
    ...(tree.length ? [`verification modified the working tree: ${tree.join('; ')}`] : []),
  ];
  if (problems.length) return { status: 'fail', reason: problems.join('; '), added, removed, changed, headMoved };
  const n = s.porcelain.length;
  const entries = `git status --porcelain unchanged (${n} entr${n === 1 ? 'y' : 'ies'})`;
  const files = Object.values(before).filter((print) => print !== 'directory').length;
  return {
    status: 'pass',
    reason: Array.isArray(start) ? entries : `HEAD and ${entries}; the content of its ${files} changed or untracked file(s) and the staged changes are as at the start`,
    added,
    removed,
    changed,
    headMoved,
  };
}

/**
 * Worktrees from `git worktree list --porcelain`.
 * @returns {{ path: string, head: string, branch: string | null, locked: boolean, detached: boolean }[]}
 */
export function parseWorktrees(text) {
  return String(text)
    .split(/\n\s*\n/)
    .map((block) => block.split('\n').filter(Boolean))
    .filter((lines) => lines.length && lines[0].startsWith('worktree '))
    .map((lines) => {
      const get = (k) => lines.find((l) => l === k || l.startsWith(k + ' '));
      const branch = get('branch');
      return {
        path: lines[0].slice('worktree '.length),
        head: (get('HEAD') ?? '').slice(5),
        branch: branch ? branch.slice('branch refs/heads/'.length) : null,
        locked: Boolean(get('locked')),
        detached: Boolean(get('detached')),
      };
    });
}

/**
 * Untracked paths that the steps read: the code, tests, scripts, configuration, specs and assets of the repository, and
 * the configuration files at its top level (package.json, tsconfig.json, vitest.config.ts). A step that passes with one
 * of them present says nothing about HEAD, which does not contain it.
 */
export const READ_BY_STEPS = /^(?:src|tests|scripts|config|poc|projects|testbeds|assets)\/|^[^/]+\.(?:[cm]?[jt]s|json)$/;

/**
 * The P1 verdict from the collected git state. Uncommitted changes to tracked files block it, and so do untracked
 * files that the steps read (READ_BY_STEPS): the result would not describe HEAD (commit first). Everything else is a
 * warning.
 * @param {{ branch: string | null, porcelain: string[], upstream: string | null, upstreamGone: boolean, aheadBehindUpstream: [number, number] | null, aheadBehindMain: [number, number] | null, shallow: boolean, fetchError: string | null }} s
 * @returns {{ status: 'pass' | 'blocked', reason: string, warnings: string[] }}
 */
export function assessGit(s) {
  const warnings = [];
  const tracked = s.porcelain.filter((l) => !l.startsWith('??'));
  const read = s.porcelain.filter((l) => l.startsWith('??') && READ_BY_STEPS.test(l.slice(3)));
  const untracked = s.porcelain.filter((l) => l.startsWith('??') && !READ_BY_STEPS.test(l.slice(3)));
  if (s.fetchError) warnings.push(`git fetch failed (${s.fetchError}): comparisons use the last fetched refs`);
  if (!s.branch) warnings.push('detached HEAD: no branch to compare with a remote');
  else if (s.upstreamGone) warnings.push(`the upstream of ${s.branch} is gone (deleted on merge?): push with -u to re-create it`);
  else if (!s.upstream) warnings.push(`${s.branch} has no upstream (a local branch)`);
  if (s.aheadBehindUpstream) {
    const [ahead, behind] = s.aheadBehindUpstream;
    if (ahead && behind) warnings.push(`diverged from ${s.upstream}: ${ahead} ahead, ${behind} behind — merge, never force-push`);
    else if (behind) warnings.push(`${behind} behind ${s.upstream}: pull before working`);
    else if (ahead) warnings.push(`${ahead} commit(s) not pushed to ${s.upstream}: CI has not seen them`);
  }
  if (s.shallow) warnings.push('shallow clone: the docs move-record check is skipped locally (git fetch --unshallow)');
  if (untracked.length) warnings.push(`untracked, not ignored: ${untracked.map((l) => l.slice(3)).join(', ')}`);
  const where = [
    s.branch ?? 'detached HEAD',
    s.aheadBehindUpstream ? `${s.aheadBehindUpstream[0]} ahead / ${s.aheadBehindUpstream[1]} behind ${s.upstream}` : null,
    s.aheadBehindMain ? `${s.aheadBehindMain[0]} ahead / ${s.aheadBehindMain[1]} behind origin/main` : null,
  ]
    .filter(Boolean)
    .join('; ');
  const open = [
    tracked.length ? `uncommitted changes to tracked files (${tracked.length})` : null,
    read.length ? `untracked files that the steps read (${read.length}: ${read.map((l) => l.slice(3)).join(', ')})` : null,
  ].filter(Boolean);
  if (open.length) return { status: 'blocked', reason: `${open.join(' and ')}: commit first, the verdict must describe HEAD; ${where}`, warnings };
  return { status: 'pass', reason: where, warnings };
}

/**
 * npm's own error lines that say the registry could not be reached: a DNS or connection error, an HTTP 5xx or 429
 * answer (npm's code E502 when the proxy cannot reach the host), a TLS chain the proxy breaks, or the audit endpoint
 * answering with an error.
 */
const REGISTRY_UNREACHABLE =
  /^npm (?:ERR!|error) (?:(?:code|errno) (?:E(?:NOTFOUND|AI_AGAIN|CONNREFUSED|CONNRESET|TIMEDOUT|5\d\d|429)|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)\b|network\b|audit endpoint returned an error)/m;

/**
 * The status of an `npm audit` step: advisories or invalid signatures fail; an unreachable registry is skipped. The
 * reason of an npm error is npm's error code and its first message line, never the line that names npm's log file.
 * @param {number | null} exitCode null when npm did not run to an exit code (see `unfinished`): blocked
 * @param {string} output stdout and stderr
 */
export function npmAuditStatus(exitCode, output) {
  if (exitCode === null) return { status: 'blocked', reason: 'npm audit gave no result: it was ended before it finished' };
  if (exitCode === 0) return { status: 'pass', reason: lastLine(output) };
  // only npm's own error lines say the registry was unreachable: an advisory whose text mentions the network is a failure
  if (REGISTRY_UNREACHABLE.test(output)) return { status: 'skipped', reason: `registry unreachable: ${npmError(output)}` };
  return { status: 'fail', reason: npmError(output) || lastLine(output) };
}

/**
 * F11, the status of `node scripts/audit-signatures.mjs` (scripts/lib/audit-signatures.mjs). Without a second pass the
 * script's own lines (`[audit-signatures] …`) are left out and npm's output is judged as any `npm audit` step's
 * (npmAuditStatus: an unreachable registry is skipped, any other npm error fails). After a second pass its verdict line
 * decides: a pass needs exit 0 and a `pass` verdict, and anything else fails with the verdict's reason (a second pass
 * that could not run is a failure, never a skip).
 * @param {number | null} exitCode null when the script did not run to an exit code: blocked
 * @param {string} output stdout and stderr
 */
export function signatureAuditStatus(exitCode, output) {
  if (exitCode === null) return npmAuditStatus(null, output);
  const verdict = parseVerdict(output);
  if (!verdict)
    return npmAuditStatus(
      exitCode,
      String(output)
        .split('\n')
        .filter((l) => !isOwnLine(l))
        .join('\n'),
    );
  if (exitCode === 0 && verdict.pass) return { status: 'pass', reason: verdict.reason };
  return { status: 'fail', reason: verdict.pass ? `exit ${exitCode} after a pass verdict: ${verdict.reason}` : verdict.reason };
}

/** "<code>: <first message line>" of npm's error lines, or '' when the output has none (an advisory report). */
function npmError(output) {
  const lines = String(output)
    .split('\n')
    .map((l) => /^npm (?:ERR!|error) (.*)$/.exec(l.trim())?.[1].trim())
    .filter(Boolean);
  const code = lines.map((l) => /^code (\S+)$/.exec(l)?.[1]).find(Boolean);
  const message = lines.find((l) => !/^(?:code|errno|syscall) \S+$/.test(l) && !/^A complete log of this run can be found in/.test(l));
  return [code, message].filter(Boolean).join(': ');
}

function lastLine(text) {
  return (
    String(text)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? ''
  );
}

/** `git ls-files` for F12's copy of the tree: the tracked files and the untracked ones that are not ignored (NUL-separated: nulFields). */
export const GIT_TREE_FILES_ARGS = Object.freeze(['ls-files', '-z', '-co', '--exclude-standard']);

/** The tracked files deleted in the working tree: GIT_TREE_FILES_ARGS lists them too, and they have nothing to scan. */
export const GIT_DELETED_FILES_ARGS = Object.freeze(['ls-files', '-z', '-d']);

/**
 * F12's status from its two gitleaks runs: the history, then a copy of the files of the tree. A run that exits
 * non-zero is a fail (it found a leak, or gitleaks broke), whatever else happened. Otherwise a run that did not finish
 * (`unfinished`), or a listed file that the copy could not read, means the scan did not see everything: blocked, never
 * "no leaks found" and never a fail.
 * @param {{ history: number | null, tree: number | null, unreadable: string[], detail: string, unfinished?: string[] }} scan
 *   the exit codes of `gitleaks git` and `gitleaks dir` (null: no exit code), the listed files the copy could not
 *   read, a line of gitleaks' output, and why a run did not finish (`unfinished` of each run that did not)
 * @returns {{ status: 'pass' | 'fail' | 'blocked', reason: string }}
 */
export function secretScanStatus({ history, tree, unreadable, detail, unfinished: stopped = [] }) {
  if ([history, tree].some((code) => code !== null && code !== 0)) return { status: 'fail', reason: `gitleaks exit ${history} (history) / ${tree} (tree): ${detail}` };
  const gaps = [...stopped];
  if ((history === null || tree === null) && !stopped.length) gaps.push('a gitleaks run gave no exit code');
  if (unreadable.length) gaps.push(`the scan of the tree could not read ${unreadable.length} listed file(s) (${unreadable.slice(0, 3).join(', ')}${unreadable.length > 3 ? ', …' : ''})`);
  if (gaps.length) return { status: 'blocked', reason: `${gaps.join('; ')}: no leak found in what was scanned` };
  return { status: 'pass', reason: 'history and tree: no leaks found' };
}

/**
 * Text with local paths replaced, so a report records no home path or user name: each [path, label] pair, longest
 * path first, is replaced wherever it begins and ends at a path boundary. A path that is empty or the filesystem root
 * (`/`, `//`) is left out: it would match at every boundary.
 * @param {string} text
 * @param {[string, string][]} pairs e.g. [[repoRoot, '.'], [homeDir, '~']]
 */
export function redact(text, pairs) {
  // a path begins where BEFORE in src/core/paths.ts lets one begin (the start of a line, whitespace, a quote, a bracket
  // or punctuation, file://), or after a colour code (also one with colon sub-parameters: ESC[38:5:196m) or a JSON
  // escape (\n, \r, \t), which tool output and the JSON report put right before a path; never inside a longer path
  // (/mnt/work/fae is not /work/fae)
  const before = String.raw`(?<=^|[\s'"\x60=:;,()\[\]{}<>|]|file://|\\[nrt]|(?:\x1b|\\u001b)\[[\d;:?]*[A-Za-z])`;
  // a path ends at a separator, a quote, a closing bracket, `|`, `:`, `,`, `;`, a colour code (ESC) or the end, or at the
  // punctuation that ends a sentence ("in /x/repo.", "/x/repo!", "(in /x/repo.)", "/x/repo...") when whitespace, a quote,
  // a closing bracket, a colour code or the end follows it, or, in the JSON report, the quote that ends the string or an
  // escape (\n, \"); never at a letter, digit, `-`, `=` or `.` that goes on with a longer name (/x/repo2, /x/repo.bak)
  const after = String.raw`(?=[/\\\s'"\x60):,;\]}>|\x1b]|[.!?]+(?:[\s'"\x60)\]}>|\\\x1b]|$)|$)`;
  let out = String(text);
  const dirs = pairs.map(([from, to]) => [String(from ?? '').replace(/\/+$/, ''), to]).filter(([d]) => d.length > 1);
  for (const [dir, to] of dirs.sort((a, b) => b[0].length - a[0].length)) {
    const esc = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(before + esc + after, 'gm'), to);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Report

const STATUS_MARK = { pass: 'pass', fail: '**FAIL**', skipped: 'skipped', blocked: '**blocked**', 'not-run': 'not run' };

/**
 * The Markdown summary: the three verdicts first (paste them into the integration merge-commit or pull request body:
 * output/ does not survive the container), then every step, skipped tests and warnings.
 * @param {{ tier: string, head: { short: string, branch: string | null }, startedAt: string, durationMs: number, machine: { cpus: number, load1Start: number, load1End: number }, tools: Record<string, string>, steps: { id: string, title: string, required: boolean, status: string, reason: string, durationMs: number }[], tests: { skipped: { file: string, name: string, hint: string }[] } | null, verdicts: { local: { line: string }, ci: { line: string }, graphify: { line: string } }, warnings: string[], reportPath: string }} r
 */
export function markdownSummary(r) {
  const secs = (ms) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(1)} s`);
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [
    `### Verification of ${r.head.short} (${r.head.branch ?? 'detached HEAD'}) — ${r.tier} tier${r.tier === 'quick' ? ' (inner loop, never a stage-end gate)' : ''}`,
    '',
    `- **Local:** ${r.verdicts.local.line}`,
    `- **CI for HEAD:** ${r.verdicts.ci.line}`,
    `- **Graphify for HEAD:** ${r.verdicts.graphify.line}`,
    '',
    `Run ${r.startedAt} UTC, ${secs(r.durationMs)}; ${r.machine.cpus} CPUs, 1-min load ${r.machine.load1Start.toFixed(2)} → ${r.machine.load1End.toFixed(2)}; ${Object.entries(r.tools)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
    '',
    '| Step | Status | Required | Time | Detail |',
    '|---|---|---|---|---|',
    ...r.steps.map((s) => `| ${s.id} ${cell(s.title)} | ${STATUS_MARK[s.status] ?? s.status} | ${s.required ? 'yes' : 'no'} | ${secs(s.durationMs)} | ${cell(s.reason)} |`),
  ];
  if (r.tests?.skipped.length) lines.push('', `Skipped tests (${r.tests.skipped.length}; never counted as passed):`, ...r.tests.skipped.map((t) => `- ${t.file} › ${t.name} — ${t.hint}`));
  if (r.warnings.length) lines.push('', 'Warnings:', ...r.warnings.map((w) => `- ${w}`));
  lines.push('', 'Technical QC, production readiness, creative review and approval are separate states, not checked here (docs/TESTING.md).', `Full record: ${r.reportPath}`);
  return lines.join('\n') + '\n';
}
