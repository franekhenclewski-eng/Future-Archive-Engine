#!/usr/bin/env node
/**
 * The Graphify review ledger tool (docs/reviews/GRAPHIFY_LEDGER.md; CLAUDE.md "Graphify findings"). The ledger is the
 * only record: every state, claim and figure printed here is derived from it and from the tracked test files by
 * scripts/lib/graphify-ledger.mjs, which `tests/graphify-ledger.test.ts` checks too.
 *
 *   npm run graphify -- status [--json]
 *       Open claims (state, severity, pull request, reviewed SHA, evidence), accepted risks, fixes not verified,
 *       the latest recorded review of each pull request with its coverage, and what the ledger records for HEAD
 *       ("no review of <sha> recorded" when there is none). Exit 0; 2 when the ledger cannot be read.
 *   npm run graphify -- check
 *       Every rule: format, lifecycle, relations, Open, coverage and severity lines, recurrence guard, and the metrics
 *       block when the file has one. The rules that need git run when git is here and the clone is not shallow;
 *       otherwise they are skipped and the run says so. Exit 0: no problem, git rules run. 1: a problem.
 *       3: no problem found, but the git rules were skipped, so the check is not complete. Offline.
 *   npm run graphify -- report [--write | --check]
 *       Print the generated metrics block; --write replaces the block between the markers (refused while `check`
 *       reports a problem or could not run the git rules); --check exits 1 when the committed block differs.
 *   npm run graphify -- match --file <path> [--symbol <name>]... [--claim "<text>"] [--pr <n>]
 *       Earlier rows that may be the same claim (score, reasons, state, claim). With --file alone: every claim whose
 *       rows name that file, open ones first (look before you change a file). Exit 0.
 *   npm run graphify -- next-id <pr>
 *       The ID the next finding of pull request <pr> gets (P<pr>-<n>).
 *   npm run graphify -- coverage <sha> [--pr <n>]
 *       Local only. Reads Graphify's check run on <sha> (and with --pr the pull request's summary review, when it still
 *       describes <sha>) with `gh api` GET requests, and prints a Coverage line to paste and the finding counts by
 *       severity. Writes nothing; a value no record states stays unknown. Never used by tests or CI.
 *   npm run graphify -- verify <id> [--before <sha>] [--revert]
 *       Local only. For a FIXED row whose quoted test exists: runs that test in a temporary git worktree at <sha>
 *       (default: the parent of the row's oldest fix commit) with HEAD's copy of the test file and HEAD's
 *       node_modules (no install, no network), and at HEAD, and prints the State: VERIFIED note to append only when
 *       vitest's JSON report shows the test failed there and passed at HEAD. With --revert the fix commits are
 *       reverted in a worktree of HEAD instead: that is evidence for the triage, but no note, since a note names a
 *       commit the test fails at. Never edits the ledger; removes its worktree. Exit 0 with a note, 1 inconclusive.
 *
 * Options for every command: --ledger <file> reads another ledger file (default: the repository's).
 * Exit 2: a usage error, or a ledger, git or gh call that cannot be read.
 * Text output is ordered by ledger position, pull request and state, never by a locale's collation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import * as L from './lib/graphify-ledger.mjs';
import { githubRepo } from './lib/verify-steps.mjs';

const LEDGER = 'docs/reviews/GRAPHIFY_LEDGER.md';

class UsageError extends Error {}

const fail = (message, code = 2) => {
  console.error(`graphify: ${message}`);
  process.exit(code);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      ledger: { type: 'string' },
      json: { type: 'boolean' },
      write: { type: 'boolean' },
      check: { type: 'boolean' },
      file: { type: 'string' },
      symbol: { type: 'string', multiple: true },
      claim: { type: 'string' },
      pr: { type: 'string' },
      before: { type: 'string' },
      revert: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (e) {
  fail(`${e.message} (npm run graphify -- --help)`);
}
const [command, ...rest] = args.positionals;
const opt = args.values;

// ---------------------------------------------------------------- repository, ledger, tracked files and git

const tryGit = (cwd, ...a) => {
  try {
    return execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 2 ** 20 });
  } catch {
    return null;
  }
};
const root = tryGit(process.cwd(), 'rev-parse', '--show-toplevel')?.trim() || process.cwd();
const ledgerPath = path.resolve(opt.ledger ?? path.join(root, LEDGER));
const ledgerName = path.relative(root, ledgerPath).startsWith('..') ? ledgerPath : path.relative(root, ledgerPath) || ledgerPath;
const tracked = new Set((tryGit(root, 'ls-files', '-z') ?? '').split('\0').filter(Boolean));
const sourceCache = new Map();
const sources = (file) => {
  if (!sourceCache.has(file)) sourceCache.set(file, tracked.has(file) ? fs.readFileSync(path.join(root, file), 'utf8') : null);
  return sourceCache.get(file);
};

function readLedger() {
  let text;
  try {
    text = fs.readFileSync(ledgerPath, 'utf8');
  } catch (e) {
    fail(`cannot read the ledger ${ledgerName}: ${e.code ?? e.message}`);
  }
  const m = L.model(text, sources);
  if (!m.rows.length) fail(`${ledgerName} has no table of findings`);
  return { text, m };
}

/**
 * The git checks of `lifecycleProblems`, or the reason they cannot run here. Commits are looked up in one
 * `git cat-file --batch-check` for every SHA the ledger names, ancestry with `git merge-base --is-ancestor`.
 */
function gitChecks(text) {
  const head = tryGit(root, 'rev-parse', 'HEAD')?.trim();
  if (!head) return { skipped: 'git is not available here' };
  if (tryGit(root, 'rev-parse', '--is-shallow-repository')?.trim() !== 'false') return { head, skipped: 'the clone is shallow (git fetch --unshallow gives the history the rules need)' };
  const commits = new Map();
  const lookUp = (shas) => {
    const todo = [...new Set(shas)].filter((s) => L.SHA_RE.test(s) && !commits.has(s));
    if (!todo.length) return;
    const out = execFileSync('git', ['-C', root, 'cat-file', '--batch-check'], { input: todo.map((s) => `${s}^{commit}`).join('\n') + '\n', encoding: 'utf8' });
    out
      .trimEnd()
      .split('\n')
      .forEach((ln, i) => commits.set(todo[i], / commit \d+$/.test(ln)));
  };
  lookUp([...text.matchAll(/`([0-9a-f]{7,40})`/g)].map((x) => x[1]));
  const isCommit = (sha) => {
    lookUp([sha]);
    return commits.get(sha) ?? false;
  };
  const ancestry = new Map();
  const isAncestor = (a, b) => {
    const key = `${a} ${b}`;
    if (!ancestry.has(key)) ancestry.set(key, isCommit(a) && isCommit(b) && tryGit(root, 'merge-base', '--is-ancestor', a, b) !== null);
    return ancestry.get(key);
  };
  return { head, isCommit, isAncestor };
}

/** GET a GitHub API path with gh (read-only: the method is pinned to GET), as parsed JSON. */
function ghGet(apiPath) {
  try {
    return JSON.parse(execFileSync('gh', ['api', '--method', 'GET', apiPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 2 ** 20 }));
  } catch (e) {
    const why =
      e.code === 'ENOENT'
        ? 'gh is not installed'
        : String(e.stderr ?? e.message)
            .trim()
            .split('\n')[0];
    fail(`gh api GET ${apiPath} failed: ${why}`);
  }
}

// ---------------------------------------------------------------- output helpers

const STATE_ORDER = ['REOPENED', 'IN_PROGRESS', 'TRIAGED', 'DETECTED', 'ACCEPTED_RISK', 'FIXED', 'VERIFIED', 'FALSE_POSITIVE'];
const short = (s) => String(s).slice(0, 7);
const clip = (s, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Open claims first (by state), then the newest pull request, then ledger order: no string collation anywhere. */
const claimOrder = (m) => (a, b) =>
  STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || (m.byId.get(b.root).pr ?? 0) - (m.byId.get(a.root).pr ?? 0) || L.orderKey(m.byId.get(a.root)) - L.orderKey(m.byId.get(b.root));
const rowInfo = (m, r) => ({ id: r.id, state: r.state, severity: L.severityOf(m, r), pr: r.pr, review: r.review, evidence: r.verification.kind, resolved: r.resolved });
const rowText = (x) => `${x.id} ${x.state}, severity ${x.severity}, pull request ${x.pr}, review \`${x.review}\`, evidence ${x.evidence}${x.resolved === 'no' ? ', thread unresolved' : ''}`;

function coverageText(rv) {
  const c = rv.coverage;
  if (c) {
    const complete = c.complete === 'yes' ? 'complete' : c.complete === 'no' ? 'partial' : 'completeness unknown';
    return `${complete}; status ${c.status}; scope ${c.scope}; findings ${c.findingsDetail ?? 'unknown'}`;
  }
  const n = rv.reportedProse;
  const name = { notInspected: 'not inspected', nonSource: 'non-source', notRechecked: 'not re-checked' };
  const prose = rv.legacyCoverage
    ? `; the intro prose gives ${Object.entries(rv.legacyCoverage)
        .map(([k, v]) => `${name[k] ?? k} ${v}`)
        .join(', ')}`
    : '';
  return `no Coverage line (coverage unknown); ${typeof n === 'number' ? `${n} finding${n === 1 ? '' : 's'}` : 'findings unknown'}${prose}`;
}

// ---------------------------------------------------------------- commands

function status() {
  const { text, m } = readLedger();
  const x = L.metrics(m);
  const head = tryGit(root, 'rev-parse', 'HEAD')?.trim() ?? null;
  const claims = [...m.defects].sort(claimOrder(m));
  const claimInfo = (d) => ({ root: d.root, state: d.state, rows: d.members.map((r) => rowInfo(m, r)) });
  const open = claims.filter((d) => L.OPEN_STATES.includes(d.state)).map(claimInfo);
  const unresolved = m.rows.filter((r) => r.resolved === 'no' && !L.OPEN_STATES.includes(m.defects.find((d) => d.root === r.defect).state)).map((r) => rowInfo(m, r));
  const accepted = claims
    .filter((d) => d.state === 'ACCEPTED_RISK')
    .map((d) => ({ ...claimInfo(d), decisions: d.members.flatMap((r) => r.hist.filter((e) => e.kind === 'state' && e.state === 'ACCEPTED_RISK').map((e) => e.ref)) }));
  const fixedNotVerified = x.fixedNotVerified.map((id) => claimInfo(m.defects.find((d) => d.root === id)));
  const latest = [...new Set(m.reviews.map((v) => v.pr))]
    .sort((a, b) => b - a)
    .map((pr) => m.reviews.filter((v) => v.pr === pr).reduce((a, b) => (b.n > a.n ? b : a)))
    .map((rv) => ({ pr: rv.pr, review: rv.n, sha: rv.sha, coverage: coverageText(rv) }));
  const out = {
    ledger: ledgerName,
    rows: x.rows,
    claims: x.defects,
    reviews: x.reviews,
    head: head ? { sha: head, ledger: L.graphifyLedgerLine(text, head) } : null,
    open,
    unresolvedThreadsOfClosedClaims: unresolved,
    acceptedRisks: accepted,
    fixedNotVerified,
    cleanupClaimsDone: x.cleanupsDone,
    reopened: x.reopenedIds,
    latestReviews: latest,
    pullRequestsWithoutReview: x.prsWithoutReview,
  };
  if (opt.json) return console.log(JSON.stringify(out, null, 2));
  const lines = [`Graphify ledger ${out.ledger}: ${x.rows} rows, ${x.defects} claims, ${x.reviews} reviews.`];
  lines.push(head ? `HEAD ${short(head)}: ${out.head.ledger}` : 'HEAD: unknown (git is not available here)');
  lines.push('', `Open claims: ${open.length}${open.length ? '' : ' (none)'}`);
  for (const d of open) lines.push(`  ${d.root} ${d.state}: ${d.rows.map(rowText).join('; ')}`);
  if (unresolved.length) lines.push('', `Unresolved threads of closed claims: ${unresolved.length}`, ...unresolved.map((r) => `  ${rowText(r)}`));
  lines.push('', `Accepted risks: ${accepted.length || 'none'}`);
  for (const d of accepted) lines.push(`  ${d.root}: ${d.decisions.join('; ')}`);
  lines.push('', `Fixed, not verified: ${fixedNotVerified.length} claims; ${x.cleanupsDone} cleanup claims done (no behaviour to test)`);
  for (const d of fixedNotVerified) lines.push(`  ${d.root}: ${d.rows.map((r) => `${r.id} ${r.state} (evidence ${r.evidence})`).join('; ')}`);
  lines.push('', `Reopened: ${x.reopenedIds.length ? x.reopenedIds.join(', ') : 'none'}`);
  lines.push('', 'Latest recorded review of each pull request:');
  for (const v of latest) lines.push(`  pull request ${v.pr}: review ${v.review} of \`${v.sha}\`: ${v.coverage}`);
  lines.push(`  no review recorded: ${x.prsWithoutReview.length ? `pull requests ${x.prsWithoutReview.join(', ')}` : 'none'}`);
  console.log(lines.join('\n'));
}

function check() {
  const { text, m } = readLedger();
  const git = gitChecks(text);
  const ctx = { sources, ...L.LEDGER_REQUIREMENTS, ...(git.skipped ? {} : { isCommit: git.isCommit, isAncestor: git.isAncestor, head: git.head }) };
  const problems = L.ledgerProblems(text, tracked, ctx);
  for (const p of problems) console.log(p);
  const gitLine = git.skipped ? `git rules skipped: ${git.skipped}; this is not a complete check` : `git rules run at HEAD ${short(git.head)}`;
  console.log(`graphify check: ${problems.length} problem${problems.length === 1 ? '' : 's'} in ${m.rows.length} rows and ${m.reviews.length} reviews; ${gitLine}.`);
  process.exit(problems.length ? 1 : git.skipped ? 3 : 0);
}

function report() {
  if (opt.write && opt.check) throw new UsageError('report takes --write or --check, not both');
  const { text, m } = readLedger();
  const block = L.renderMetrics(L.metrics(m));
  if (!opt.write && !opt.check) return console.log(block);
  let committed;
  try {
    committed = L.committedBlock(text);
  } catch (e) {
    fail(`${ledgerName}: ${e.message}`, 1);
  }
  if (committed === null) fail(`${ledgerName} has no metrics markers: the "Metrics" section with ${L.METRICS_BEGIN} and ${L.METRICS_END} is added once, by hand`, 1);
  if (opt.check) {
    if (committed === block) return console.log('graphify report: the committed metrics block is the one the ledger gives.');
    console.log('graphify report: the committed metrics block differs from the one the ledger gives: run `npm run graphify -- report --write`.');
    process.exit(1);
  }
  const git = gitChecks(text);
  if (git.skipped) fail(`not written: the git rules cannot run (${git.skipped}), and a block is written only from a ledger that passes every rule`, 1);
  const problems = [...L.formatProblems(text, tracked), ...L.lifecycleProblems(m, { sources, tracked, ...L.LEDGER_REQUIREMENTS, isCommit: git.isCommit, isAncestor: git.isAncestor, head: git.head })];
  if (problems.length) {
    for (const p of problems) console.log(p);
    fail(`not written: the ledger has ${problems.length} problem(s), and a rejected note can still change a derived state`, 1);
  }
  if (committed === block) return console.log('graphify report: the metrics block is already up to date.');
  fs.writeFileSync(ledgerPath, L.replaceBlock(text, block));
  console.log(`graphify report: metrics block written to ${ledgerName}.`);
}

function match() {
  if (!opt.file) throw new UsageError('match needs --file <path>');
  const file = opt.file.replace(/^\.\//, '');
  const symbols = opt.symbol ?? [];
  const pr = opt.pr === undefined ? null : Number(opt.pr);
  if (pr !== null && !Number.isInteger(pr)) throw new UsageError(`--pr ${opt.pr} is not a pull request number`);
  const { m } = readLedger();
  const claimOf = (r) => m.defects.find((d) => d.root === r.defect);
  if (!symbols.length && opt.claim === undefined) {
    const claims = m.defects.filter((d) => d.members.some((r) => r.where.file === file)).sort(claimOrder(m));
    console.log(`Claims whose rows name ${file}: ${claims.length}${claims.length ? '' : ' (none)'}`);
    for (const d of claims) {
      console.log(`  ${d.root} ${d.state}${L.OPEN_STATES.includes(d.state) ? ' (open)' : ''}: ${d.members.map((r) => `${r.id} ${r.state} (pull request ${r.pr}, review \`${r.review}\`)`).join('; ')}`);
      console.log(`    ${clip(m.byId.get(d.root).finding)}`);
    }
    return;
  }
  const found = L.candidates(m, { where: { file, symbols }, finding: opt.claim ?? '', pr });
  console.log(
    `Earlier rows that may be the same claim (file ${file}${symbols.length ? `, symbols ${symbols.join(', ')}` : ''}${pr !== null ? `, rows of pull request ${pr} and earlier` : ''}): ${found.length}${found.length ? '' : ' (none)'}`,
  );
  for (const c of found) {
    const d = claimOf(c.row);
    console.log(`  score ${c.score}: ${c.row.id} ${c.row.state} (pull request ${c.row.pr}, review \`${c.row.review}\`; claim ${d.root} ${d.state}): ${c.why}`);
    console.log(`    ${clip(c.row.finding)}`);
  }
  if (found.length) console.log('Link a new row to each: DUPLICATE of / RECURRING of (the same claim) or SIMILAR to (a look-alike with another cause).');
}

function nextIdCommand() {
  const pr = Number(rest[0]);
  if (!Number.isInteger(pr) || pr < 1) throw new UsageError('next-id needs a pull request number');
  console.log(L.nextId(readLedger().m, pr));
}

function coverage() {
  const sha = rest[0];
  if (!sha || !L.SHA_RE.test(sha)) throw new UsageError('coverage needs a commit SHA (7 to 40 lowercase hex digits)');
  const pr = opt.pr === undefined ? null : Number(opt.pr);
  if (pr !== null && !Number.isInteger(pr)) throw new UsageError(`--pr ${opt.pr} is not a pull request number`);
  const repo = githubRepo(tryGit(root, 'remote', 'get-url', 'origin')) ?? L.REPOSITORY;
  const runs = ghGet(`repos/${repo}/commits/${sha}/check-runs?check_name=Graphify&filter=all&per_page=100`).check_runs ?? [];
  const cr = L.checkRunCoverage(runs);
  if (!cr) fail(`no Graphify check run on ${sha}: no review of it exists to record (it is missing, not passed)`);
  if (cr.pending) fail(`Graphify's review of ${sha} has not finished (check run ${cr.id}: "${cr.title}"): nothing to record yet`);
  const notes = [];
  let summary = null;
  if (pr !== null) {
    for (let page = 1; !summary; page++) {
      const list = ghGet(`repos/${repo}/pulls/${pr}/reviews?per_page=100&page=${page}`);
      for (const r of [...list].reverse()) {
        if (!String(r.user?.login ?? '').startsWith('graphify')) continue;
        const s = L.summaryReviewCoverage(r.body, cr.sha ?? sha);
        if (s) summary = { id: r.id, ...s };
        if (summary) break;
      }
      if (list.length < 100) break;
    }
    if (!summary) notes.push(`no summary review on pull request ${pr} describes ${short(sha)} any more (it is rewritten for each new head): scope and non-source stay unknown`);
  } else notes.push('scope and non-source files come from the summary review: pass --pr <n> to read it (only while it still describes this commit)');
  if (summary?.incrementalWithoutCommit)
    notes.push(
      'the summary review says only the open review comments were re-checked (an incremental review) but names no commit: write "scope incremental since `<sha of the review before>`" from the ledger',
    );
  const c = {
    status: cr.status,
    scope: summary?.scope,
    changed: cr.changed ?? summary?.changed,
    inspected: cr.inspected ?? summary?.inspected,
    notInspected: cr.notInspected ?? summary?.notInspected,
    nonSource: summary?.nonSource,
    findings: cr.findings,
    counts: cr.counts,
    rechecked: cr.rechecked ?? summary?.rechecked,
    notRechecked: cr.notRechecked ?? summary?.notRechecked,
    source: [`check run ${cr.id}`, summary ? `summary review ${summary.id}` : null].filter(Boolean).join(', '),
  };
  if (!c.status) notes.push('no text of the check run says how the code review ended: status unknown');
  notes.push('re-raised: write the IDs of earlier rows of this pull request that this review raised again with no new row ("none" if there are none)');
  console.log(`Graphify check run ${cr.id} on ${cr.sha ?? sha}: conclusion ${cr.conclusion}; "${cr.title}".`);
  console.log(`Reviewed SHA \`${cr.sha ?? sha}\`.`);
  console.log(L.coverageLine(c));
  const counts = Object.entries(cr.counts ?? {});
  console.log(
    `Findings by severity (check run): ${counts.length ? counts.map(([k, v]) => `${k} ${v}`).join(', ') : 'none stated'}. Write one Severity entry per row of the review: "Severity: <id> <P0|P1|P2|P3|cleanup|unknown>, …".`,
  );
  for (const n of notes) console.log(`Note: ${n}.`);
}

function verify() {
  const id = rest.join(' ');
  if (!id) throw new UsageError('verify needs a row ID');
  const { text, m } = readLedger();
  const row = m.byId.get(id);
  if (!row) fail(`no row ${id} in the ledger`);
  if (row.state !== 'FIXED') fail(`${id} is ${row.state}: only a FIXED row is verified by a test run${row.state === 'VERIFIED' ? ' (it already is)' : ''}`);
  const tests = row.verification.found.filter((t, i, a) => a.findIndex((u) => u.file === t.file && u.title === t.title) === i);
  if (!tests.length) fail(`${id} quotes no test title that exists at HEAD (evidence ${row.verification.kind}): nothing to run`);
  const git = gitChecks(text);
  if (git.skipped) fail(`git is needed: ${git.skipped}`);
  const missing = row.fixes.filter((f) => !git.isCommit(f));
  if (!row.fixes.length || missing.length) fail(`${id}: ${row.fixes.length ? `fix commit(s) ${missing.join(', ')} not in this history` : 'no fix commit recorded'}`);
  const oldest = row.fixes.find((f) => row.fixes.every((g) => git.isAncestor(f, g))) ?? row.fixes[0];
  const before = opt.before ?? tryGit(root, 'rev-parse', `${oldest}^`)?.trim();
  if (!before || !git.isCommit(before)) fail(`the commit before the fix (${opt.before ?? `${oldest}^`}) is not in this history`);
  const inBefore = row.fixes.filter((f) => git.isAncestor(f, before));
  if (!opt.revert && inBefore.length) fail(`${short(before)} already contains the fix ${inBefore.join(', ')}: pass --before <a commit without it>`);
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(vitest)) fail(`no vitest in ${path.join(root, 'node_modules')}: run the project's setup first (this command installs nothing)`);
  const env = { ...process.env, VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS ?? '1' };
  delete env.FAE_TEST_TIER;
  const runTest = (cwd, file, title, out) => {
    const a = [vitest, 'run', file, '-t', L.titlePattern(title, { source: false }), '--reporter=json', `--outputFile=${out}`];
    const r = spawnSync(process.execPath, a, { cwd, env, encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 64 * 2 ** 20 });
    const shown = path.relative(cwd, vitest).startsWith('..') ? vitest : path.relative(cwd, vitest);
    console.log(`  $ (cd ${cwd} && node ${shown} run ${file} -t '${a[4]}' --reporter=json --outputFile=${out}) → exit ${r.status ?? r.signal}`);
    try {
      return JSON.parse(fs.readFileSync(out, 'utf8'));
    } catch {
      return null;
    }
  };
  let conclusive = 0;
  for (const t of tests) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'graphify-verify-'));
    const tree = path.join(tmp, 'tree');
    console.log(`${id}: \`${t.file}\` "${t.title}"`);
    try {
      const add = (rev) => execFileSync('git', ['-C', root, 'worktree', 'add', '--detach', tree, rev], { stdio: ['ignore', 'pipe', 'pipe'] });
      let where = `at ${short(before)}`;
      if (opt.revert) {
        add('HEAD');
        // newest fix first
        const order = [...row.fixes].sort((a, b) => (git.isAncestor(a, b) ? 1 : git.isAncestor(b, a) ? -1 : 0));
        const r = spawnSync('git', ['-C', tree, 'revert', '--no-commit', ...order], { encoding: 'utf8' });
        console.log(`  $ git revert --no-commit ${order.join(' ')} (in a worktree of HEAD) → exit ${r.status}`);
        if (r.status !== 0) {
          console.log('  inconclusive: the fix does not revert cleanly at HEAD');
          continue;
        }
        where = `at HEAD with ${order.join(', ')} reverted`;
      } else add(before);
      fs.mkdirSync(path.dirname(path.join(tree, t.file)), { recursive: true });
      fs.copyFileSync(path.join(root, t.file), path.join(tree, t.file));
      if (fs.existsSync(path.join(root, 'node_modules')) && !fs.existsSync(path.join(tree, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
      const beforeReport = runTest(tree, t.file, t.title, path.join(tmp, 'before.json'));
      const afterReport = runTest(root, t.file, t.title, path.join(tmp, 'after.json'));
      const o = L.verifyOutcome(beforeReport, afterReport, t.title);
      console.log(`  ${o.conclusive ? 'conclusive' : 'inconclusive'} (${where}): ${o.reason}`);
      for (const f of (o.failures ?? []).slice(0, 3)) console.log(`    failure: ${clip(String(f).split('\n')[0], 200)}`);
      if (!o.conclusive) continue;
      if (opt.revert) {
        console.log('  evidence for the triage only: a reverted worktree is not a commit, so no State note (it names a commit the test fails at)');
        continue;
      }
      conclusive++;
      console.log(`  append to the Classification cell of ${id}:`);
      console.log(`  ${L.verifiedNote({ head: git.head, file: t.file, title: t.title, failsAt: before })}`);
    } finally {
      // only this worktree: `git worktree prune` would also drop the records of other checkouts whose folder is missing
      const removed = !fs.existsSync(tree) || spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', tree], { stdio: 'ignore' }).status === 0;
      if (!removed) console.log(`  the temporary worktree ${tree} could not be removed: \`git worktree remove --force ${tree}\``);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  process.exit(conclusive ? 0 : 1);
}

const COMMANDS = { status, check, report, match, 'next-id': nextIdCommand, coverage, verify };

if (opt.help || !command) {
  console.log(
    fs
      .readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .filter((l) => /^ \* {2}/.test(l) || /^ \* (Options|Exit|Text)/.test(l))
      .map((l) => l.replace(/^ \* ?/, ''))
      .join('\n'),
  );
  process.exit(command || opt.help ? 0 : 2);
}
if (!COMMANDS[command]) fail(`unknown command "${command}" (npm run graphify -- --help)`);
try {
  COMMANDS[command]();
} catch (e) {
  if (e instanceof UsageError) fail(`${e.message} (npm run graphify -- --help)`);
  throw e;
}
