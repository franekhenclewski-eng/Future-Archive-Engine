/**
 * The Graphify review ledger (docs/reviews/GRAPHIFY_LEDGER.md, CLAUDE.md "Graphify findings") and its tool
 * (`npm run graphify`, scripts/graphify.mjs over scripts/lib/graphify-ledger.mjs).
 *
 * The format rules: every finding row has a unique ID and an allowed classification, a DUPLICATE names a row that
 * exists, every named test file is tracked, every SHA is 7 to 40 lowercase hex digits, and a later classification names
 * the commit it was made in or checked at ("Later: FALSE_POSITIVE at `abc1234`"). The lifecycle rules: each row's state
 * (DETECTED, TRIAGED, IN_PROGRESS, FIXED, VERIFIED, REOPENED, ACCEPTED_RISK, FALSE_POSITIVE) is derived from its text,
 * "Open" lists exactly the rows in an open state and the unresolved threads, a VERIFIED note proves the fix with a test
 * and the commit it fails at (or a later complete review), and repeats are linked (DUPLICATE of, RECURRING of, SIMILAR
 * to) so that a claim is counted once. Coverage and Severity lines, the metrics block and the CLI are tested too.
 *
 * Fixtures are synthetic ledgers built here; git is a stub, except in the tests of the real ledger's history from the
 * baseline commit (append-only versions, rule A frozen), which read the local git history and skip on a shallow clone.
 * No network: `graphify coverage` (gh GET) is never run here, and `graphify verify` (a test run in a temporary worktree)
 * is tested through its pure parts only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import * as L from '../scripts/lib/graphify-ledger.mjs';
import type { CheckRun, LifecycleContext, VitestReport } from '../scripts/lib/graphify-ledger.mjs';

// the parser used to live here; nothing imports these today, they stay exported for compatibility
export { cells, tables, CLASSIFICATIONS, FINDING_HEADER, ledgerProblems } from '../scripts/lib/graphify-ledger.mjs';
export type { LedgerRow, LedgerTable } from '../scripts/lib/graphify-ledger.mjs';

const LEDGER = 'docs/reviews/GRAPHIFY_LEDGER.md';
const CLI = path.join('scripts', 'graphify.mjs');
const { cells, tables, FINDING_HEADER, ledgerProblems } = L;

const tracked = () => new Set(execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean));
const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
const tmpFile = (name: string, text: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-graphify-'));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, name), text);
  return path.join(dir, name);
};
const cli = (args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
  spawnSync(process.execPath, [path.resolve(CLI), ...args], { encoding: 'utf8', cwd: options.cwd ?? process.cwd(), env: options.env ?? process.env, maxBuffer: 64 * 2 ** 20 });
const shallow = () => execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'true';

// ------------------------------------------------------------------ synthetic ledgers

const HDR = '| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |\n|---|---|---|---|---|---|---|';
type CoverageOptions = Partial<Record<'status' | 'scope' | 'changed' | 'inspected' | 'notInspected' | 'nonSource' | 'complete' | 'findings' | 'reRaised' | 'source', string | number>>;
/** A Coverage line; every field can be replaced. */
const COV = (o: CoverageOptions = {}) =>
  'Coverage: ' +
  [
    `status ${o.status ?? 'completed'}`,
    `scope ${o.scope ?? 'whole'}`,
    `changed ${o.changed ?? 10}`,
    `inspected ${o.inspected ?? 10}`,
    `not inspected ${o.notInspected ?? 0}`,
    `non-source ${o.nonSource ?? 'unknown'}`,
    `complete ${o.complete ?? 'yes'}`,
    `findings ${o.findings ?? 'unknown'}`,
    're-checked unknown',
    'not re-checked unknown',
    `re-raised ${o.reRaised ?? 'none'}`,
    `source ${o.source ?? 'check run 1'}`,
  ].join('; ') +
  '.';

type ReviewSpec = { pr: number; sha: string; n?: number; intro?: string[]; rows: string[][] };
type Spec = { reviews: ReviewSpec[]; open?: string[]; recurring?: { claim: string; ids: string[]; relation: string; cls?: string }[] };

/** A ledger with the reviews (newest pull request first, as the file has them), Recurring claims and Open. */
function ledger({ reviews, open = [], recurring }: Spec): string {
  const out = ['# Graphify review ledger', ''];
  if (recurring) {
    out.push('## Recurring claims', '', '| Claim (own words) | Where | Raised as | Classification | Why it does not hold | Pinning test | Relation |', '|---|---|---|---|---|---|---|');
    for (const g of recurring) out.push(`| ${g.claim} | x | ${g.ids.join(', ')} | ${g.cls ?? 'FALSE_POSITIVE'} | y | z | ${g.relation} |`);
    out.push('');
  }
  for (const pr of [...new Set(reviews.map((r) => r.pr))].sort((a, b) => b - a)) {
    out.push(`## Pull request ${pr}`, '');
    for (const rv of reviews.filter((r) => r.pr === pr).sort((a, b) => (b.n ?? 1) - (a.n ?? 1))) {
      out.push(`### Review ${rv.n ?? 1} of \`${rv.sha}\``, '', ...(rv.intro ?? []), '', HDR);
      for (const r of rv.rows) out.push(`| ${r.join(' | ')} |`);
      out.push('');
    }
  }
  out.push('## Open', '', '| ID | Pull request | Reviewed | Why it is open | What closes it |', '|---|---|---|---|---|');
  for (const id of open) out.push(`| ${id} | 1 | \`aaaaaaa\` | x | y |`);
  out.push('');
  return out.join('\n');
}

const TITLE = 'keeps the lock when the owner is alive';
const TESTS: Record<string, string> = {
  'tests/a.test.ts': `describe('a', () => { it('${TITLE}', () => {}); it.each(cases)('maps %s to a stop', () => {}); });`,
};
const sources = (f: string) => TESTS[f] ?? null;
// the git stub: c1 < c2 < c3 < c4 < aaaaaaa < bbbbbbb, each an ancestor of the later ones; nothing else is a commit
const ORDER = ['c1c1c1c', 'c2c2c2c', 'c3c3c3c', 'c4c4c4c', 'aaaaaaa', 'bbbbbbb'];
const git: LifecycleContext = {
  isCommit: (s) => ORDER.includes(s),
  isAncestor: (a, b) => ORDER.indexOf(a) >= 0 && ORDER.indexOf(a) <= ORDER.indexOf(b),
  head: 'bbbbbbb',
  sources,
};

const run = (spec: Spec, ctx: LifecycleContext = git) => {
  const m = L.model(ledger(spec), sources);
  return { m, problems: L.lifecycleProblems(m, ctx), state: (id: string) => m.byId.get(id)?.state };
};
const has = (problems: string[], re: RegExp) => problems.some((p) => re.test(p));
const expectHas = (problems: string[], re: RegExp) => expect(has(problems, re), `${re} in:\n${problems.join('\n')}`).toBe(true);
const expectNot = (problems: string[], re: RegExp) => expect(has(problems, re), `${re} in:\n${problems.join('\n')}`).toBe(false);

/** A finding row: ID, Where, Finding, Classification, Evidence, Thread, Resolved. */
const R = (id: string, cls: string, ev = 'x', resolved = 'n/a', where = '`src/a.ts`:1, `foo`', finding = 'something wrong') => [id, where, finding, cls, ev, 'summary only', resolved];
const PR1 = (rows: string[][], intro = [COV()]): Spec => ({ reviews: [{ pr: 1, sha: 'c1c1c1c', rows, intro }] });
const WITH_TEST = `fixed in \`c2c2c2c\`; \`tests/a.test.ts\` "${TITLE}"`;

// ------------------------------------------------------------------ the real ledger and the format rules

describe('Graphify ledger: the real file and the format rules', () => {
  it('has a valid row for each finding, and lists every finding still open under Open', () => {
    const text = fs.readFileSync(LEDGER, 'utf8');
    const files = tracked();
    const read = (f: string) => (files.has(f) ? fs.readFileSync(f, 'utf8') : null);
    expect(ledgerProblems(text, files, { sources: read, ...L.LEDGER_REQUIREMENTS })).toEqual([]);
    const all = tables(text);
    const rows = all.filter((t) => t.header.join('|') === FINDING_HEADER.join('|')).flatMap((t) => t.rows);
    expect(rows.length).toBeGreaterThan(140);
    expect(all.filter((t) => t.section === 'Recurring claims').flatMap((t) => t.rows).length).toBeGreaterThanOrEqual(19);
    expect(all.filter((t) => t.section === 'Open').flatMap((t) => t.rows).length).toBeGreaterThan(0);
  });

  /** IDs of "same claim" rows that the rows' own links keep apart (a triage judgment) and that the section's intro does not name. */
  const unnamedJudgments = (text: string) => {
    const m = L.model(text, () => null);
    const intro = text.slice(text.indexOf('## Recurring claims'), text.indexOf('| Claim (own words) |'));
    const named = (id: string) => new RegExp(`(^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\#]/g, '\\$&')}(?![\\w-])`).test(intro);
    return m.recurring
      .filter((g) => g.relation === 'same claim' && new Set(g.ids.map((id) => m.linkRoot.get(id))).size > 1)
      .flatMap((g) => g.ids)
      .filter((id) => !named(id));
  };

  it('Recurring claims: every row states its Relation, and each "same claim" beyond the links is named as a judgment', () => {
    const text = fs.readFileSync(LEDGER, 'utf8');
    const m = L.model(text, () => null);
    expect(m.recurring.length).toBeGreaterThanOrEqual(19);
    expect(m.recurring.filter((g) => !g.relationWritten)).toEqual([]);
    expect(m.recurring.filter((g) => g.relation === 'separate defects').map((g) => g.ids)).toEqual([['P11-2', 'P12-1', 'P13-1', 'P14-1']]);
    expect(unnamedJudgments(text)).toEqual([]);
    // negative controls: without the column every row is refused under the ledger's requirements; a judgment the intro
    // does not name is found
    const noColumn = text.replace('| Pinning test | Relation |\n|---|---|---|---|---|---|---|', '| Pinning test |\n|---|---|---|---|---|---|').replace(/ (?:same claim|separate defects) \|$/gm, '');
    const missing = L.lifecycleProblems(
      L.model(noColumn, () => null),
      L.LEDGER_REQUIREMENTS,
    ).filter((p) => /no Relation column/.test(p));
    expect(missing.length).toBe(m.recurring.length);
    const table = text.indexOf('| Claim (own words) |');
    expect(unnamedJudgments(text.slice(0, table).replace(/\b(?:H6-4|C-15)\b/g, 'one more') + text.slice(table))).toEqual(['H6-4', 'C-15']);
  });

  it('every review has a Coverage line: its count is the intro count, no partial review is complete, and the counts reconcile', () => {
    const text = fs.readFileSync(LEDGER, 'utf8');
    const m = L.model(text, () => null);
    expect(m.reviews.length).toBeGreaterThanOrEqual(56);
    expect(m.reviews.filter((v) => !v.coverage).map((v) => v.sha)).toEqual([]);
    expect(m.reviews.flatMap((v) => (v.coverage?.problems ?? []).map((p) => `${v.sha}: ${p}`))).toEqual([]);
    expect(m.reviews.filter((v) => v.coverage?.findings !== v.reportedProse).map((v) => v.sha)).toEqual([]);
    // a review that did not finish, read part of the files, or reviewed only what changed since the last one, is never complete
    const partial = m.reviews.filter((v) => v.coverage?.status !== 'completed' || v.coverage.scope !== 'whole' || v.coverage.notInspected !== 0);
    expect(partial.filter((v) => v.coverage?.complete === 'yes').map((v) => v.sha)).toEqual([]);
    expect(m.reviews.filter((v) => v.coverage?.status === 'unfinished').every((v) => v.coverage?.complete === 'no')).toBe(true);
    // what Graphify counted = the findings the rows hold + the repeats a review raised again without a row
    const counted = m.reviews.reduce((n, v) => n + (v.coverage?.findings ?? NaN), 0);
    const inRows = m.rows.reduce((n, r) => n + r.groupSize, 0);
    const repeats = m.reviews.reduce((n, v) => n + (v.coverage?.reRaised.length ?? 0), 0);
    expect(counted).toBe(inRows + repeats);
    expect(repeats).toBeGreaterThan(0);
    // negative controls: a review without its line, a repeat left out, and an unfinished review called complete
    const at = (sha: string) => m.reviews.find((v) => v.sha === sha)?.coverage?.raw ?? '';
    const req = { ...L.LEDGER_REQUIREMENTS, requireCoverage: true };
    const without = L.lifecycleProblems(
      L.model(text.replace(at('81af4c7') + '\n', ''), () => null),
      req,
    );
    expect(without.filter((p) => /no Coverage line/.test(p))).toEqual([expect.stringMatching(/^review 81af4c7 .*no Coverage line$/)]);
    const repeatLost = text.replace(at('5fabd7e'), at('5fabd7e').replace('re-raised P12-1;', 're-raised none;'));
    expect(repeatLost).not.toBe(text);
    expectHas(
      L.lifecycleProblems(
        L.model(repeatLost, () => null),
        req,
      ),
      new RegExp(`^counts: Graphify counted ${counted} findings, the rows hold ${inRows} and the reviews name ${repeats - 1} repeats$`),
    );
    const called = text.replace(at('81af4c7'), at('81af4c7').replace('complete no;', 'complete yes;'));
    expectHas(
      L.lifecycleProblems(
        L.model(called, () => null),
        req,
      ),
      /^review 81af4c7 .*complete yes needs status completed/,
    );
  });

  it('Severity lines: required from pull request 18 on for a review with rows, one entry per row, and an open P1 is high-risk', () => {
    const text = fs.readFileSync(LEDGER, 'utf8');
    const m = L.model(text, () => null);
    const ownRows = (v: (typeof m.reviews)[number]) => m.rows.filter((r) => r.pr === v.pr && r.review === v.sha);
    expect(L.LEDGER_REQUIREMENTS.requireCoverage).toBe(true);
    expect(m.reviews.filter((v) => v.pr >= 18 && ownRows(v).length > 0 && !v.severity).map((v) => v.sha)).toEqual([]);
    expect(m.reviews.flatMap((v) => (v.severity?.problems ?? []).map((p) => `${v.sha}: ${p}`))).toEqual([]);
    for (const v of m.reviews.filter((x) => x.severity))
      expect([...(v.severity?.map.keys() ?? [])].sort()).toEqual(
        ownRows(v)
          .map((r) => r.id)
          .sort(),
      );
    expect(m.reviews.filter((v) => v.severity).length).toBeGreaterThan(0);
    expect(L.metrics(m).highRisk.open).toContain('P13-2');
    // negative control: without its Severity line, a review of pull request 18 is refused under the ledger's requirements
    const line = m.reviews.find((v) => v.sha === '81af4c7')?.severity?.line ?? 0;
    expect(line).toBeGreaterThan(0);
    const without = text
      .split('\n')
      .filter((_, i) => i + 1 !== line)
      .join('\n');
    expectHas(
      L.lifecycleProblems(
        L.model(without, () => null),
        L.LEDGER_REQUIREMENTS,
      ),
      /^review 81af4c7 .*no Severity line$/,
    );
  });

  // The old checker's expected lists on its own fixtures (before the Open rules moved into the lifecycle rules, §9 of
  // the design): every line they named is still reported, with the Open messages in the new wording.
  const OLD_FIXTURE_2 = [
    'line 17: A-1 is used twice (first on line 13)',
    'line 18: a row with no ID',
    'line 41: Open lists Q-1, which no finding row has',
    'line 14: A-2: STILL_OPEN names no fix commit and is not listed under Open',
    'line 15: A-3: "WONTFIX" does not start with a classification',
    'line 16: A-4: a DUPLICATE of Q-7, which no row has',
    'line 20: A-6: FIXED_LATER names no fix commit and is not listed under Open',
    'line 21: A-7: no classification on record, but not listed under Open',
    'line 22: A-8: Resolved is n/a for an inline thread',
    'line 39: Open lists A-9, whose row is classified, fixed or resolved',
    'line 25: A-11: the later classification "STILL_OPEN" names no commit',
    'line 25: A-11: STILL_OPEN names no fix commit and is not listed under Open',
    'line 26: A-12: a DUPLICATE of itself',
    'line 27: A-13: an unresolved thread, but not listed under Open',
    'heading "Review 0": names no reviewed SHA',
    'line 5: a recurring claim raised as Z-9, which no row has',
    'line 19: tests/nowhere.test.ts is not a tracked file',
    'line 20: ABC1234 looks like a SHA but is not 7 to 40 lowercase hex digits',
    'line 40: abc12 looks like a SHA but is not 7 to 40 lowercase hex digits',
  ];
  const OLD_FIXTURE_3 = [
    'line 10: A-4: FIXED_LATER names no fix commit and is not listed under Open',
    'line 11: A-5: STILL_OPEN names no fix commit and is not listed under Open',
    'line 12: A-6: the later classification "FALSE_POSITIVE, checked on `abc1234`" does not read "<CLASSIFICATION> in|at `<commit>`"',
    'line 13: A-7: the later classification "FALSE_POSITIVE at HEAD" names no commit',
  ];
  const where = (p: string) => /^(line \d+|heading "[^"]*")/.exec(p)?.[1];

  const head = `| ${FINDING_HEADER.join(' | ')} |\n|---|---|---|---|---|---|---|`;
  const thread = '[r1](https://github.com/o/r/pull/1#discussion_r1)';
  const fixture2 = [
    '## Recurring claims', // 1
    '',
    '| Claim | Where | Raised as (ids) | Classification | Why | Test |',
    '|---|---|---|---|---|---|',
    '| c | w | A-1, Z-9 (twice) | FALSE_POSITIVE | x | none |', // 5: Z-9 → caught
    '',
    '## Pull request 1',
    '',
    '### Review 1 of `abc1234`',
    '',
    head, // 11, 12
    `| A-1 | w | f | FALSE_POSITIVE | \`tests/docs.test.ts\` | ${thread} | yes |`, // 13: ok
    '| A-2 | w | f | STILL_OPEN | none | summary only | n/a |', // 14: TRIAGED, not under Open → caught
    '| A-3 | w | f | WONTFIX | x | summary only | n/a |', // 15: not a classification → caught
    '| A-4 | w | f | FALSE_POSITIVE; DUPLICATE of A-1 and Q-7 | x | summary only | n/a |', // 16: Q-7 → caught
    '| A-1 | w | f | FALSE_POSITIVE | x | summary only | n/a |', // 17: ID twice → caught
    '|  | w | f | FALSE_POSITIVE | x | summary only | n/a |', // 18: no ID → caught
    '| A-5 | w | f | FALSE_POSITIVE | `tests/nowhere.test.ts` | summary only | n/a |', // 19: untracked → caught
    '| A-6 | w | f | FIXED_LATER | fixed in `ABC1234` | summary only | n/a |', // 20: upper-case SHA, so no fix: TRIAGED → caught twice
    '| A-7 | w | f | not recorded (never triaged) | x | summary only | n/a |', // 21: DETECTED, not under Open → caught
    `| A-8 | w | f | FALSE_POSITIVE | x | ${thread} | n/a |`, // 22: inline thread with n/a → caught
    '| A-9 | w | f | STILL_OPEN | fixed in `abc1234` | summary only | n/a |', // 23: FIXED, but listed under Open → caught there
    '| A-10 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE in `abc1234` | x | summary only | n/a |', // 24: ok
    '| A-11 | w | f | FALSE_POSITIVE Later: STILL_OPEN | x | summary only | n/a |', // 25: a note with no commit → caught
    '| A-12 | w | f | DUPLICATE of A-12 | x | summary only | n/a |', // 26: itself, no class of its own, DETECTED → caught three times
    `| A-13 | w | f | FALSE_POSITIVE | x | ${thread} | no |`, // 27: unresolved, not under Open → caught
    '',
    '### Review 0', // 29
    '',
    head, // 31, 32
    '| B-1 | w | f | NEEDS_REPRODUCTION | x | summary only | n/a |', // 33: ok (under Open)
    '',
    '## Open',
    '',
    '| ID | Pull request | Reviewed | Why it is open | What closes it |',
    '|---|---|---|---|---|',
    '| A-9 | 1 | `abc1234` | x | y |', // 39: FIXED → caught
    '| B-1 | 1 | `abc12` | x | y |', // 40: SHA too short → caught
    '| Q-1 | 1 | `abc1234` | x | y |', // 41: no such row → caught
  ].join('\n');
  const fixture3 = [
    '## Pull request 1', // 1
    '',
    '### Review 1 of `abc1234`',
    '',
    head, // 5, 6
    '| A-1 | w | f | not recorded (outcome on record) Later: FALSE_POSITIVE at `abc1234` | x. Later, at `abc1234`: a probe | summary only | n/a |', // 7: ok, no fix commit needed
    '| A-2 | w | f | NEEDS_REPRODUCTION Later: STILL_OPEN at `abc1234` | reproduced at HEAD; fix pending | summary only | n/a |', // 8: ok (under Open)
    '| A-3 | w | f | not recorded (outcome on record) Later: FIXED_LATER at `abc1234`; DUPLICATE of A-1 | fixed in `def5678` | summary only | n/a |', // 9: ok
    '| A-4 | w | f | not recorded (outcome on record) Later: FIXED_LATER at `abc1234` | cleanup applied in `def5678` | summary only | n/a |', // 10: no "fixed in": TRIAGED → caught
    '| A-5 | w | f | NEEDS_REPRODUCTION Later: STILL_OPEN at `abc1234` | reproduced at HEAD; fix pending | summary only | n/a |', // 11: not under Open → caught
    '| A-6 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE, checked on `abc1234` | x | summary only | n/a |', // 12: not the form, so DETECTED → caught twice
    '| A-7 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE at HEAD | x | summary only | n/a |', // 13: no commit, so DETECTED → caught twice
    '| A-8 | w | f | STILL_OPEN (cleanup; not applied) | x | summary only | n/a |', // 14: ok (under Open)
    '',
    '## Open',
    '',
    '| ID | Pull request | Reviewed | Why it is open | What closes it |',
    '|---|---|---|---|---|',
    '| A-2 | 1 | `abc1234` | STILL_OPEN: reproduced at HEAD; fix pending | a fix |', // 20
    '| A-8 | 1 | `abc1234` | STILL_OPEN (cleanup) at HEAD, not applied | the cleanup |', // 21
  ].join('\n');

  it('the checker still catches bad rows', () => {
    expect(ledgerProblems(fixture2, new Set(['tests/docs.test.ts']))).toEqual([
      'line 17: A-1 is used twice (first on line 13)',
      'line 18: a row with no ID',
      'line 41: Open lists Q-1, which no finding row has',
      'line 15: A-3: "WONTFIX" does not start with a classification',
      'line 16: A-4: a DUPLICATE of Q-7, which no row has',
      'line 22: A-8: Resolved is n/a for an inline thread',
      'line 25: A-11: the later classification "STILL_OPEN" names no commit',
      'line 26: A-12: a DUPLICATE of itself',
      'heading "Review 0": names no reviewed SHA',
      'line 5: a recurring claim raised as Z-9, which no row has',
      'line 19: tests/nowhere.test.ts is not a tracked file',
      'line 20: ABC1234 looks like a SHA but is not 7 to 40 lowercase hex digits',
      'line 40: abc12 looks like a SHA but is not 7 to 40 lowercase hex digits',
      'line 26: A-12: DUPLICATE of A-12 needs its own class at the commit it was checked at (STILL_OPEN, FIXED_LATER, FALSE_POSITIVE, STALE_REVIEW_OR_INDEX or NEEDS_REPRODUCTION)',
      'line 14: A-2 is TRIAGED, but not listed under Open',
      'line 20: A-6 is TRIAGED, but not listed under Open',
      'line 21: A-7 is DETECTED, but not listed under Open',
      'line 39: Open lists A-9, which is FIXED',
      'line 26: A-12 is DETECTED, but not listed under Open',
      'line 27: A-13 is FALSE_POSITIVE with an unresolved thread, but not listed under Open',
    ]);
  });

  it('accepts a classification made later at the commit it was checked at, and keeps a STILL_OPEN with no fix under Open', () => {
    expect(ledgerProblems(fixture3, new Set())).toEqual([
      'line 12: A-6: the later classification "FALSE_POSITIVE, checked on `abc1234`" does not read "<CLASSIFICATION> in|at `<commit>`"',
      'line 13: A-7: the later classification "FALSE_POSITIVE at HEAD" names no commit',
      'line 10: A-4 is TRIAGED, but not listed under Open',
      'line 11: A-5 is TRIAGED, but not listed under Open',
      'line 12: A-6 is DETECTED, but not listed under Open',
      'line 13: A-7 is DETECTED, but not listed under Open',
    ]);
  });

  it('every line the old checker reported on its fixtures is still reported (the Open rules moved, none was lost)', () => {
    const now2 = new Set(ledgerProblems(fixture2, new Set(['tests/docs.test.ts'])).map(where));
    const now3 = new Set(ledgerProblems(fixture3, new Set()).map(where));
    expect(OLD_FIXTURE_2.map(where).filter((w) => !now2.has(w))).toEqual([]);
    expect(OLD_FIXTURE_3.map(where).filter((w) => !now3.has(w))).toEqual([]);
    // negative control: a fixture with a line fixed is no longer reported there
    const fixed = fixture3.replace('Later: FALSE_POSITIVE at HEAD', 'Later: FALSE_POSITIVE at `abc1234`');
    expect(ledgerProblems(fixed, new Set()).map(where)).not.toContain('line 13');
  });

  it('splits cells at unescaped pipes only, and keeps each table with its heading and section', () => {
    expect(cells('| a | b \\| c | `d` |')).toEqual(['a', 'b | c', '`d`']);
    const t = tables(['## S', '', '### H `abc1234`', '', '| X | Y |', '|---|---|', '| 1 | 2 |', '', 'text', '| P |', '|---|', '| q |'].join('\n'));
    expect(t.map((x) => [x.section, x.heading, x.header, x.rows])).toEqual([
      ['S', 'H `abc1234`', ['X', 'Y'], [{ line: 7, cells: ['1', '2'] }]],
      ['S', 'H `abc1234`', ['P'], [{ line: 12, cells: ['q'] }]],
    ]);
  });

  it('reads a State note as a note: a DUPLICATE before it names the row, not "<id> State: …"', () => {
    const spec = PR1([R('A-1', 'FALSE_POSITIVE'), R('A-2', 'STILL_OPEN; DUPLICATE of A-1 State: IN_PROGRESS at `c2c2c2c` (pull request 19)')]);
    spec.open = ['A-2'];
    expect(ledgerProblems(ledger(spec), new Set(), { sources })).toEqual([]);
    // negative control: a DUPLICATE of a row that does not exist is still caught before a State note
    const bad = PR1([R('A-1', 'FALSE_POSITIVE'), R('A-2', 'STILL_OPEN; DUPLICATE of A-9 State: IN_PROGRESS at `c2c2c2c` (pull request 19)')]);
    bad.open = ['A-2'];
    expect(ledgerProblems(ledger(bad), new Set(), { sources })).toEqual(['line 12: A-2: a DUPLICATE of A-9, which no row has']);
  });
});

// ------------------------------------------------------------------ lifecycle states

describe('Graphify ledger: lifecycle states', () => {
  it('maps each class to a state, and the Open table must equal the open states', () => {
    const spec = PR1([
      R('A-1', 'not recorded (summary)'),
      R('A-2', 'STILL_OPEN'),
      R('A-3', 'STILL_OPEN', 'fixed in `c2c2c2c`'),
      R('A-4', 'STILL_OPEN', WITH_TEST),
      R('A-5', 'FALSE_POSITIVE'),
      R('A-6', 'STALE_REVIEW_OR_INDEX'),
      R('A-7', 'NEEDS_REPRODUCTION'),
      R('A-8', 'SUPERSEDED_BY_REFACTOR', 'fixed in `c3c3c3c`'),
      R('A-9', 'FIXED_LATER'),
    ]);
    spec.open = ['A-1', 'A-2', 'A-7', 'A-9'];
    const { state, problems } = run(spec);
    expect(['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8', 'A-9'].map(state)).toEqual([
      'DETECTED',
      'TRIAGED',
      'FIXED',
      'VERIFIED',
      'FALSE_POSITIVE',
      'FALSE_POSITIVE',
      'DETECTED',
      'FIXED',
      'TRIAGED',
    ]);
    expect(problems).toEqual([]);
    // negative controls: an open row missing from Open, and a closed row listed
    spec.open = ['A-1', 'A-2', 'A-7', 'A-5'];
    const p2 = run(spec).problems;
    expectHas(p2, /A-9 is TRIAGED.*not listed under Open/);
    expectHas(p2, /Open lists A-5, which is FALSE_POSITIVE/);
  });

  it('a cleanup ends at FIXED, never VERIFIED; a printf title matches its expanded cases', () => {
    const { state, m } = run(
      PR1([
        R('B-1', 'STILL_OPEN (cleanup)', WITH_TEST),
        R('B-2', 'STILL_OPEN', 'fixed in `c2c2c2c`; `tests/a.test.ts` "maps %s to a stop"'),
        R('B-3', 'STILL_OPEN', 'fixed in `c2c2c2c`; `tests/a.test.ts` "a title nobody wrote"'),
      ]),
    );
    expect(state('B-1')).toBe('FIXED');
    expect(state('B-2')).toBe('VERIFIED');
    // negative control: a quoted title that does not exist is no verification, and the protection is lost
    expect(state('B-3')).toBe('FIXED');
    expect(m.byId.get('B-3')?.verification.kind).toBe('test-missing');
    expect(L.metrics(m).protectionLost).toEqual(['B-3']);
  });

  it('titleIn: the whole literal or its start, never a substring inside a literal; titleMatches reads a reported name', () => {
    const src = `it('${TITLE}', () => {})`;
    expect(L.titleIn(src, TITLE)).toBe(true);
    expect(L.titleIn(src, 'keeps the lock')).toBe(true);
    expect(L.titleIn(src, 'the lock when the owner')).toBe(false); // negative control
    expect(L.titleIn(`// ${TITLE}`, TITLE)).toBe(false); // a comment is not a test
    expect(L.titleIn(`it.each(xs)('maps %s to a stop', f)`, 'maps %s to a stop')).toBe(true);
    // the name vitest reports for a case of it.each, and the pattern `graphify verify` passes to -t
    expect(L.titleMatches('maps SIGTERM to a stop', 'maps %s to a stop')).toBe(true);
    expect(L.titleMatches('it maps SIGTERM to a stop', 'maps %s to a stop')).toBe(false); // negative control: anchored
    expect(new RegExp(L.titlePattern('a (b) [c]? %s', { source: false })).test('a (b) [c]? x')).toBe(true);
  });

  it('forward rows (pull request 18 on) are FIXED until a VERIFIED note proves it with a test and the commit it fails at', () => {
    const base = (cls: string): Spec => ({
      reviews: [{ pr: 18, sha: 'c1c1c1c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', cls, `fixed in \`c3c3c3c\`; \`tests/a.test.ts\` "${TITLE}"`)] }],
    });
    expect(run(base('STILL_OPEN')).state('P18-1')).toBe('FIXED'); // no derived VERIFIED for new rows
    const ok = run(base(`STILL_OPEN State: VERIFIED at \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}" fails at \`c2c2c2c\`)`));
    expect(ok.state('P18-1')).toBe('VERIFIED');
    expect(ok.problems).toEqual([]);
    // negative controls: a claim with no test, no "fails at", "fails at" a commit with the fix, a title that does not exist
    expectHas(run(base('STILL_OPEN State: VERIFIED at `c4c4c4c` (checked by hand)')).problems, /VERIFIED needs a regression test that exists/);
    expectHas(run(base(`STILL_OPEN State: VERIFIED at \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}")`)).problems, /names no pre-fix commit it fails at/);
    expectHas(run(base(`STILL_OPEN State: VERIFIED at \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}" fails at \`c4c4c4c\`)`)).problems, /already contains the fix/);
    expectHas(run(base('STILL_OPEN State: VERIFIED at `c4c4c4c` (`tests/a.test.ts` "no such title" fails at `c2c2c2c`)')).problems, /VERIFIED needs a regression test that exists/);
  });

  it('VERIFIED by a review: recorded, complete, with the fix, and not raising the claim again', () => {
    const spec = (cov: string, extra: string[][] = []): Spec => ({
      reviews: [
        { pr: 18, sha: 'c1c1c1c', n: 1, intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', 'STILL_OPEN State: VERIFIED at `c4c4c4c` (review `c4c4c4c`)', 'fixed in `c3c3c3c`')] },
        { pr: 18, sha: 'c4c4c4c', n: 2, intro: [cov, ...(extra.length ? [`Severity: ${extra.map((x) => `${x[0]} P3`).join(', ')}.`] : [])], rows: extra },
      ],
    });
    const ok = run(spec(COV({ findings: 0 })));
    expect(ok.problems).toEqual([]);
    expect(ok.state('P18-1')).toBe('VERIFIED');
    // negative controls: a partial review, a review that raised the claim again, a review before the fix, its own review
    expectHas(run(spec(COV({ findings: 0, complete: 'no', scope: 'incremental since `c1c1c1c`' }))).problems, /does not verify the fix/);
    expectHas(run(spec(COV({ findings: 1, reRaised: 'P18-1' }))).problems, /does not verify the fix/);
    const before = spec(COV({ findings: 0 }));
    before.reviews[1].sha = 'c2c2c2c';
    before.reviews[0].rows[0][3] = 'STILL_OPEN State: VERIFIED at `c4c4c4c` (review `c2c2c2c`)';
    expectHas(run(before).problems, /does not verify the fix/);
    const own = spec(COV({ findings: 0 }));
    own.reviews[0].rows[0][3] = 'STILL_OPEN State: VERIFIED at `c4c4c4c` (review `c1c1c1c`)';
    expectHas(run(own).problems, /does not verify the fix/);
  });

  it('a VERIFIED note on a row with no fix changes nothing (it cannot close an open finding)', () => {
    const spec = PR1([R('V-1', `STILL_OPEN State: VERIFIED at \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}" fails at \`c2c2c2c\`)`, 'x')]);
    spec.open = ['V-1'];
    expect(run(spec).state('V-1')).toBe('TRIAGED');
  });

  it('State notes: grammar, derived states may not be written, references required', () => {
    const mk = (note: string) => {
      const s = PR1([R('S-1', `STILL_OPEN ${note}`)]);
      s.open = ['S-1'];
      return run(s);
    };
    expect(mk('State: IN_PROGRESS at `c2c2c2c` (pull request 19)').problems).toEqual([]);
    expect(mk('State: IN_PROGRESS at `c2c2c2c` (pull request 19)').state('S-1')).toBe('IN_PROGRESS');
    expectHas(mk('State: IN_PROGRESS at `c2c2c2c` (soon)').problems, /IN_PROGRESS names no pull request/);
    expectHas(mk('State: FIXED at `c2c2c2c` (x)').problems, /FIXED is derived, never written/);
    expectHas(mk('State: in progress').problems, /does not read/);
    const accepted = 'State: ACCEPTED_RISK at `c2c2c2c` (owner decision https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-123)';
    const a = PR1([R('S-1', `STILL_OPEN ${accepted}`)]);
    const ra = run(a);
    expect(ra.state('S-1')).toBe('ACCEPTED_RISK');
    expect(ra.problems).toEqual([]); // not open, so not listed under Open
    a.open = ['S-1'];
    expectHas(run(a).problems, /Open lists S-1, which is ACCEPTED_RISK/); // negative control
    expectHas(run(PR1([R('S-1', 'STILL_OPEN State: ACCEPTED_RISK at `c2c2c2c` (we think it is fine)')])).problems, /ACCEPTED_RISK names no owner decision/);
    // an IN_PROGRESS row is closed only by an ordered fix note, not by fix text alone
    const ip = PR1([R('S-2', 'STILL_OPEN State: IN_PROGRESS at `c2c2c2c` (pull request 19)', 'fixed in `c3c3c3c`')]);
    ip.open = ['S-2'];
    expect(run(ip).state('S-2')).toBe('IN_PROGRESS');
    expect(run(PR1([R('S-2', 'STILL_OPEN State: IN_PROGRESS at `c2c2c2c` (pull request 19) Later: FIXED_LATER in `c3c3c3c`', 'x')])).state('S-2')).toBe('FIXED');
  });

  it('ACCEPTED_RISK names a decision on this repository or a tracked decision record', () => {
    // fixture paths are built from D, so this file names no untracked docs path itself (tests/docs.test.ts)
    const D = 'docs';
    const mk = (ref: string) =>
      run({ reviews: [{ pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [R('S-1', `STILL_OPEN State: ACCEPTED_RISK at \`c2c2c2c\` (${ref})`)] }] }, { ...git, tracked: new Set([`${D}/decisions/x.md`]) });
    expect(mk('owner decision https://github.com/franekhenclewski-eng/Future-Archive-Engine/pull/7#issuecomment-123').problems).toEqual([]);
    expect(mk(`owner decision \`${D}/decisions/x.md\``).problems).toEqual([]);
    expectHas(mk('owner decision https://github.com/someone/else/issues/1#issuecomment-5').problems, /names no owner decision/);
    expectHas(mk(`owner decision \`${D}/decisions/missing.md\``).problems, /names no owner decision/);
  });

  it('REOPENED: in the row, after a fix; and a REOPENED note needs an earlier fix', () => {
    const s = PR1([R('O-1', 'STILL_OPEN Later: FIXED_LATER in `c2c2c2c` Later: STILL_OPEN at `c3c3c3c`; REOPENED', 'x')]);
    s.open = ['O-1'];
    const r = run(s);
    expect(r.state('O-1')).toBe('REOPENED');
    expect(r.problems).toEqual([]);
    // fixed again: an ordered fix note closes it, the old fix text does not
    expect(run(PR1([R('O-1', 'STILL_OPEN Later: FIXED_LATER in `c2c2c2c` Later: STILL_OPEN at `c3c3c3c`; REOPENED Later: FIXED_LATER in `c4c4c4c`', 'x')])).state('O-1')).toBe('FIXED');
    const bad = PR1([R('O-2', 'STILL_OPEN Later: STILL_OPEN at `c3c3c3c`; REOPENED', 'x')]);
    bad.open = ['O-2'];
    expectHas(run(bad).problems, /REOPENED, but the row records no earlier fix/); // negative control
  });

  it('a row that holds at a commit which already has its fix must be marked REOPENED (same-row recurrence)', () => {
    const mk = (cls: string, open: string[] = []): Spec => ({ reviews: [{ pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [R('O-3', cls, 'fixed in `c2c2c2c`')] }], open });
    expectHas(run(mk('STILL_OPEN Later: STILL_OPEN at `c4c4c4c`')).problems, /holds at c4c4c4c, which already contains its fix c2c2c2c/);
    expect(run(mk('STILL_OPEN Later: STILL_OPEN at `c4c4c4c`; REOPENED', ['O-3'])).problems).toEqual([]);
    // negative control: held at a commit before the fix is the ordinary convention
    expect(run(mk('NEEDS_REPRODUCTION Later: STILL_OPEN at `c1c1c1c`')).problems).toEqual([]);
    // a new row whose "fix" was already in its reviewed commit
    expectHas(run({ reviews: [{ pr: 7, sha: 'c4c4c4c', intro: [COV()], rows: [R('O-4', 'STILL_OPEN', 'fixed in `c2c2c2c`')] }] }).problems, /holds at c4c4c4c, which already contains its fix/);
  });
});

// ------------------------------------------------------------------ recurrence

describe('Graphify ledger: recurrence and claims', () => {
  it('RECURRING of a fixed defect reopens; of an unfixed one, or before the fix reached the reviewed commit, is refused', () => {
    const base = (cls: string, sha = 'c4c4c4c'): Spec => ({
      reviews: [
        { pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'STILL_OPEN', 'fixed in `c2c2c2c`')] },
        { pr: 2, sha, intro: [COV()], rows: [R('U-1', cls)] },
      ],
      open: ['U-1'],
    });
    const ok = run(base('STILL_OPEN; RECURRING of T-1'));
    expect(ok.state('U-1')).toBe('REOPENED');
    expect(ok.problems).toEqual([]);
    expect(L.metrics(ok.m).reopened.ever).toBe(1);
    expect(ok.m.defects.length).toBe(1); // one claim, not two
    expectHas(run(base('STILL_OPEN; RECURRING of T-9')).problems, /RECURRING of T-9, which no row has/);
    expectHas(run(base('STILL_OPEN; RECURRING of U-1')).problems, /RECURRING of itself/);
    const unfixed = base('STILL_OPEN; RECURRING of T-1');
    unfixed.reviews[0].rows = [R('T-1', 'STILL_OPEN', 'x')];
    unfixed.open = ['T-1', 'U-1'];
    expectHas(run(unfixed).problems, /which was never fixed/);
    expectHas(run(base('STILL_OPEN; RECURRING of T-1', 'c1c1c1c')).problems, /its fix is not in the reviewed commit/);
  });

  it('a DUPLICATE that holds at a commit which already has the target fix must be RECURRING', () => {
    const spec: Spec = {
      reviews: [
        { pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'STILL_OPEN', 'fixed in `c2c2c2c`')] },
        { pr: 2, sha: 'c4c4c4c', intro: [COV()], rows: [R('U-1', 'STILL_OPEN; DUPLICATE of T-1')] },
      ],
      open: ['U-1'],
    };
    expectHas(run(spec).problems, /that is RECURRING of T-1, not a DUPLICATE/);
    // negative control: the same DUPLICATE at a commit before the fix is an unresolved repeat
    spec.reviews[1].sha = 'c1c1c1c';
    expectNot(run(spec).problems, /RECURRING of T-1, not a DUPLICATE/);
    // and a FALSE_POSITIVE repeat of a fixed defect is a stale report, not a recurrence
    spec.reviews[1].sha = 'c4c4c4c';
    spec.reviews[1].rows = [R('U-1', 'FALSE_POSITIVE; DUPLICATE of T-1')];
    spec.open = [];
    const r = run(spec);
    expect(r.problems).toEqual([]);
    expect(r.m.byId.get('U-1')?.relationKinds[0].kind).toBe('STALE_OR_DUPLICATE_REPORT (fixed defect re-raised)');
  });

  it('a DUPLICATE with no class of its own is undecided (DETECTED), never its target state, and is rejected', () => {
    const spec = (cls: string, target = WITH_TEST): Spec => ({
      reviews: [
        { pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'STILL_OPEN', target)] },
        { pr: 18, sha: 'c4c4c4c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', cls)] },
      ],
      open: ['P18-1'],
    });
    for (const target of [WITH_TEST, 'fixed in `c2c2c2c`']) {
      const pure = run(spec('DUPLICATE of T-1', target));
      expect(pure.state('T-1')).toBe(target === WITH_TEST ? 'VERIFIED' : 'FIXED');
      expect(pure.state('P18-1')).toBe('DETECTED'); // not VERIFIED or FIXED by inheritance
      expectHas(pure.problems, /DUPLICATE of T-1 needs its own class/);
    }
    // negative control: with its own class the DUPLICATE is accepted (a false repeat of a fixed defect)
    const ok = spec('FALSE_POSITIVE; DUPLICATE of T-1');
    ok.open = [];
    expect(run(ok).problems).toEqual([]);
  });

  it('a new RECURRING row closes with its own "fixed in", like any STILL_OPEN row', () => {
    const spec = (ev: string, open: string[] = []): Spec => ({
      reviews: [
        { pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'STILL_OPEN', 'fixed in `c2c2c2c`')] },
        { pr: 18, sha: 'c3c3c3c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', 'STILL_OPEN; RECURRING of T-1', ev)] },
      ],
      open,
    });
    const fixed = run(spec('fixed in `c4c4c4c`'));
    expect(fixed.state('P18-1')).toBe('FIXED');
    expect(fixed.problems).toEqual([]);
    expect(L.metrics(fixed.m).reopened.ever).toBe(1);
    const open = run(spec('x', ['P18-1']));
    expect(open.state('P18-1')).toBe('REOPENED'); // negative control: no fix, still open
    expect(open.problems).toEqual([]);
  });

  it('SIMILAR to keeps two claims; a self-link, a missing target or the same target as DUPLICATE is refused', () => {
    const spec: Spec = {
      reviews: [
        { pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'FALSE_POSITIVE')] },
        { pr: 2, sha: 'c2c2c2c', intro: [COV()], rows: [R('U-1', 'FALSE_POSITIVE; SIMILAR to T-1')] },
      ],
    };
    const r = run(spec);
    expect(r.problems).toEqual([]);
    expect(r.m.defects.length).toBe(2);
    spec.reviews[1].rows = [R('U-1', 'FALSE_POSITIVE; SIMILAR to U-1')];
    expectHas(run(spec).problems, /SIMILAR to itself/);
    spec.reviews[1].rows = [R('U-1', 'FALSE_POSITIVE; SIMILAR to Q-1')];
    expectHas(run(spec).problems, /SIMILAR to Q-1, which no row has/);
    spec.reviews[1].rows = [R('U-1', 'FALSE_POSITIVE; DUPLICATE of T-1; SIMILAR to T-1')];
    expectHas(run(spec).problems, /cannot be both the same defect and a similar one/);
  });

  it('Recurring claims: Relation values, one claim row per finding, no same-defect link in "separate defects"', () => {
    const two: Spec = { reviews: [{ pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'FALSE_POSITIVE'), R('T-2', 'FALSE_POSITIVE')] }] };
    const sameClaim = run({ ...two, recurring: [{ claim: 'c', ids: ['T-1', 'T-2'], relation: 'same claim' }] });
    expect(sameClaim.problems).toEqual([]);
    expect(sameClaim.m.defects.length).toBe(1);
    expect(run({ ...two, recurring: [{ claim: 'c', ids: ['T-1', 'T-2'], relation: 'separate defects' }] }).m.defects.length).toBe(2);
    expectHas(run({ ...two, recurring: [{ claim: 'c', ids: ['T-1', 'T-2'], relation: 'maybe' }] }).problems, /Relation is "maybe"/);
    expectHas(
      run({
        ...two,
        recurring: [
          { claim: 'c', ids: ['T-1'], relation: 'same claim' },
          { claim: 'd', ids: ['T-1', 'T-2'], relation: 'same claim' },
        ],
      }).problems,
      /T-1 is also raised in the claim/,
    );
    const linked: Spec = { reviews: [{ pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'FALSE_POSITIVE'), R('T-2', 'FALSE_POSITIVE; DUPLICATE of T-1')] }] };
    expectHas(run({ ...linked, recurring: [{ claim: 'c', ids: ['T-1', 'T-2'], relation: 'separate defects' }] }).problems, /the links already make T-1, T-2 one claim/);
    // a row of three groups, one of them linked: "separate defects" adds no merge and is allowed
    const three: Spec = { reviews: [{ pr: 1, sha: 'c1c1c1c', intro: [COV()], rows: [R('T-1', 'FALSE_POSITIVE'), R('T-2', 'FALSE_POSITIVE; DUPLICATE of T-1'), R('T-3', 'FALSE_POSITIVE')] }] };
    const sep = run({ ...three, recurring: [{ claim: 'c', ids: ['T-1', 'T-2', 'T-3'], relation: 'separate defects' }] });
    expect(sep.problems).toEqual([]);
    expect(sep.m.defects.length).toBe(2);
  });

  it('forward IDs are P<pr>-<n>; the recurrence guard flags an unlinked match, history is grandfathered', () => {
    const old = R('G-1', 'STILL_OPEN', 'fixed in `c2c2c2c`', 'n/a', '`src/lock.ts`:10, `createWhole`', 'the lock directory is taken over while its owner is alive');
    const spec = (cls: string, id = 'P18-1'): Spec => ({
      reviews: [
        { pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [old] },
        {
          pr: 18,
          sha: 'c4c4c4c',
          intro: [COV(), `Severity: ${id} P2.`],
          rows: [R(id, cls, 'x', 'n/a', '`src/lock.ts`:12, `createWhole`', 'the lock directory is taken over while the owner is still alive')],
        },
      ],
      open: /STILL_OPEN|RECURRING/.test(cls) ? [id] : [],
    });
    expectHas(run(spec('FALSE_POSITIVE')).problems, /P18-1 matches G-1 \(same file, same symbol/);
    expect(run(spec('FALSE_POSITIVE; SIMILAR to G-1')).problems).toEqual([]);
    expect(run(spec('FALSE_POSITIVE; DUPLICATE of G-1')).problems).toEqual([]);
    expect(run(spec('STILL_OPEN; RECURRING of G-1')).problems).toEqual([]);
    expectHas(run(spec('FALSE_POSITIVE; SIMILAR to G-1', 'X18-1')).problems, /numbered P18-<n>/);
    // negative control: the same pair in history (before pull request 18) is not flagged
    const hist = spec('FALSE_POSITIVE');
    hist.reviews[1].pr = 17;
    hist.reviews[1].rows[0][0] = 'P17-1';
    hist.reviews[1].intro = [COV()];
    expectNot(run(hist).problems, /matches G-1/);
    // the match tool finds both for any query, highest score first
    const c = L.candidates(run(hist).m, { id: 'new', pr: 99, where: { file: 'src/lock.ts', symbols: ['createWhole'] }, finding: 'lock taken over' });
    expect(c.map((x) => x.row.id).sort()).toEqual(['G-1', 'P17-1']);
    expect(L.candidates(run(hist).m, { where: { file: 'src/other.ts' }, finding: 'nothing alike' })).toEqual([]);
  });

  it('nextId gives the next P<pr>-<n> of a pull request', () => {
    const m = run({
      reviews: [
        {
          pr: 18,
          sha: 'c1c1c1c',
          intro: [COV(), 'Severity: P18-1 P2, P18-3 P2.'],
          rows: [R('P18-1', 'FALSE_POSITIVE'), R('P18-3', 'FALSE_POSITIVE', 'x', 'n/a', '`src/b.ts`:1', 'other words entirely')],
        },
      ],
    }).m;
    expect(L.nextId(m, 18)).toBe('P18-4');
    expect(L.nextId(m, 19)).toBe('P19-1');
  });
});

// ------------------------------------------------------------------ coverage, severity and counts

describe('Graphify ledger: coverage and severity of each review', () => {
  const p = (cov: string) => run(PR1([R('A-5', 'FALSE_POSITIVE')], [cov])).problems;

  it('Coverage grammar: fields in order, unknown allowed, complete yes only for a whole, finished review', () => {
    expect(p(COV())).toEqual([]);
    expect(p(COV({ changed: 'unknown', inspected: 'unknown', notInspected: 'unknown', complete: 'unknown', scope: 'unknown' }))).toEqual([]);
    expect(p(COV({ scope: 'incremental since `c1c1c1c`', complete: 'no' }))).toEqual([]);
    expectHas(p(COV({ notInspected: 3, changed: 13, complete: 'yes' })), /complete yes needs/);
    expectHas(p(COV({ scope: 'incremental since `c1c1c1c`', complete: 'yes' })), /complete yes needs/);
    expectHas(p(COV({ status: 'unfinished', complete: 'yes' })), /complete yes needs/);
    expectHas(p(COV({ changed: 12 })), /inspected 10 \+ not inspected 0 is not changed 12/);
    expectHas(p(COV({ status: 'great' })), /status "great"/);
    expectHas(p(COV({ changed: 'many' })), /neither a number nor unknown/);
    expectHas(p(COV({ source: 'unknown' })), /no source named/);
    expectHas(p(COV().replace('changed 10; inspected 10', 'inspected 10; changed 10')), /out of order/);
    expectHas(p('Coverage: status completed.'), /no "scope"/);
  });

  it('Coverage: complete must equal its derivation; status may be unknown; an unfinished review is never complete', () => {
    expectHas(p(COV({ changed: 13, notInspected: 3, complete: 'unknown' })), /complete unknown, but .* give no/);
    expectHas(p(COV({ status: 'unfinished', complete: 'unknown' })), /give no/);
    expect(p(COV({ status: 'unfinished', complete: 'no' }))).toEqual([]);
    expect(p(COV({ status: 'unknown', complete: 'unknown' }))).toEqual([]);
    expectHas(p(COV({ status: 'unknown', complete: 'yes' })), /complete yes needs/);
    // negative control: a finished whole review with nothing left out written as unknown is also wrong
    expectHas(p(COV({ complete: 'unknown' })), /give yes/);
  });

  it('re-raised IDs exist; the counts reconcile globally, and per review from pull request 18 on', () => {
    const spec: Spec = {
      reviews: [
        { pr: 1, sha: 'c1c1c1c', n: 1, intro: [COV({ findings: 2 })], rows: [R('A-5', 'FALSE_POSITIVE'), R('A-6', 'FALSE_POSITIVE')] },
        { pr: 1, sha: 'c2c2c2c', n: 2, intro: [COV({ findings: 1, reRaised: 'A-5' })], rows: [] },
      ],
    };
    const check = (s: Spec, extra: LifecycleContext = {}) => L.lifecycleProblems(L.model(ledger(s), sources), { ...git, reconcile: true, ...extra });
    expect(check(spec, { strictCounts: true })).toEqual([]);
    spec.reviews[1].intro = [COV({ findings: 2, reRaised: 'A-5' })];
    expectHas(check(spec), /Graphify counted 4 findings, the rows hold 2 and the reviews name 1 repeats/);
    expectHas(check(spec, { strictCounts: true }), /findings 2 is not rows 0/);
    expectNot(check(spec), /findings 2 is not rows 0/); // history: no per-review count unless asked
    // from pull request 18 on the per-review count always applies
    const forward: Spec = { reviews: [{ pr: 18, sha: 'c1c1c1c', intro: [COV({ findings: 2 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', 'FALSE_POSITIVE')] }] };
    expectHas(check(forward), /findings 2 is not rows 1/);
    forward.reviews[0].intro = [COV({ findings: 1 }), 'Severity: P18-1 P2.'];
    expectNot(check(forward), /is not rows/);
    spec.reviews[1].intro = [COV({ findings: 1, reRaised: 'Z-1' })];
    expectHas(run(spec).problems, /re-raised Z-1, which no row has/);
  });

  it('a repeat named in re-raised after the fix reached that commit must be classified in the row', () => {
    const spec = (later = ''): Spec => ({
      reviews: [
        { pr: 18, n: 1, sha: 'c1c1c1c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', `STILL_OPEN${later}`, 'fixed in `c2c2c2c`')] },
        { pr: 18, n: 2, sha: 'c4c4c4c', intro: [COV({ findings: 1, reRaised: 'P18-1' })], rows: [] },
      ],
    });
    expectHas(run(spec()).problems, /re-raised P18-1, whose fix is already in c4c4c4c/);
    expect(run(spec(' Later: FALSE_POSITIVE at `c4c4c4c`')).problems).toEqual([]);
    // negative control: re-raised before the fix reached the reviewed commit needs nothing
    const before = spec();
    before.reviews[0].sha = 'aaaaaaa';
    before.reviews[0].rows[0][4] = 'fixed in `c3c3c3c`';
    before.reviews[1].sha = 'c2c2c2c';
    expectNot(run(before).problems, /whose fix is already in/);
  });

  it('VERIFIED by review only through a later complete review of the same pull request; "fails at" must be a commit', () => {
    const spec = (pr2: number): Spec => ({
      reviews: [
        { pr: 18, n: 1, sha: 'c1c1c1c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', 'STILL_OPEN State: VERIFIED at `c4c4c4c` (review `c4c4c4c`)', 'fixed in `c3c3c3c`')] },
        { pr: pr2, n: 2, sha: 'c4c4c4c', intro: [COV({ findings: 0 })], rows: [] },
      ],
    });
    expect(run(spec(18)).problems).toEqual([]);
    expectHas(run(spec(25)).problems, /does not verify the fix: it must be a later review of pull request 18/); // another pull request never read the file
    const bad: Spec = {
      reviews: [
        {
          pr: 18,
          sha: 'c1c1c1c',
          intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'],
          rows: [R('P18-1', `STILL_OPEN State: VERIFIED in \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}" fails at \`deadbee\`)`, 'fixed in `c3c3c3c`')],
        },
      ],
    };
    expectHas(run(bad).problems, /fails at `deadbee`" is not a commit/);
  });

  it('a partial review is never counted as complete, and unknown stays unknown', () => {
    const spec: Spec = {
      reviews: [
        { pr: 1, sha: 'c1c1c1c', n: 1, intro: [COV({ changed: 10, inspected: 7, notInspected: 3, complete: 'no' })], rows: [R('A-5', 'FALSE_POSITIVE')] },
        { pr: 1, sha: 'c2c2c2c', n: 2, intro: [COV({ changed: 'unknown', inspected: 'unknown', notInspected: 'unknown', complete: 'unknown' })], rows: [] },
        { pr: 1, sha: 'c3c3c3c', n: 3, intro: [], rows: [] },
      ],
    };
    const m = L.model(ledger(spec), sources);
    const x = L.metrics(m);
    expect([x.coverage.complete, x.coverage.partial, x.coverage.unknown]).toEqual([0, 1, 2]);
    expect([x.coverage.inspected, x.coverage.ofReviewable, x.coverage.reviewsWithCounts]).toEqual([7, 10, 1]);
    expectHas(L.lifecycleProblems(m, { requireCoverage: true }), /c3c3c3c.*no Coverage line/);
    expectNot(L.lifecycleProblems(m, {}), /no Coverage line/); // not required until the Coverage lines are written
  });

  it('Severity line: exactly the IDs of its review, known values only; required from pull request 18', () => {
    const mk = (sev: string | null, pr = 18): Spec => ({
      reviews: [
        {
          pr,
          sha: 'c1c1c1c',
          intro: [COV({ findings: 2 }), ...(sev ? [sev] : [])],
          rows: [R(`P${pr}-1`, 'FALSE_POSITIVE', 'x', 'n/a', '`src/a.ts`:1', 'alpha beta gamma'), R(`P${pr}-2`, 'FALSE_POSITIVE', 'x', 'n/a', '`src/b.ts`:1', 'delta epsilon zeta')],
        },
      ],
    });
    const lp = (s: Spec, ctx: LifecycleContext = {}) => L.lifecycleProblems(L.model(ledger(s), sources), ctx);
    expect(lp(mk('Severity: P18-1 P1, P18-2 unknown.'), { requireCoverage: true })).toEqual([]);
    expectHas(lp(mk('Severity: P18-1 P1.')), /Severity has no entry for P18-2/);
    expectHas(lp(mk('Severity: P18-1 P1, P18-2 P2, P18-3 P2.')), /names P18-3, which is not a row/);
    expectHas(lp(mk('Severity: P18-1 high, P18-2 P2.')), /is not "<id> <severity>"/);
    expectHas(lp(mk(null), { requireCoverage: true }), /no Severity line/);
    expect(lp(mk(null, 17), { requireCoverage: true })).toEqual([]); // history: optional
    // a review with no row of its own (no finding, or only repeats) needs no Severity line; the one before it still does
    const noRows: Spec = { reviews: [...mk(null).reviews, { pr: 18, sha: 'c2c2c2c', n: 2, intro: [COV({ findings: 0, scope: 'incremental since `c1c1c1c`', complete: 'no' })], rows: [] }] };
    const problems = lp(noRows, { requireCoverage: true });
    expectNot(problems, /c2c2c2c.*no Severity line/);
    expectHas(problems, /c1c1c1c.*no Severity line/);
  });

  it('a Coverage line written by coverageLine parses back, with complete derived and unknown kept', () => {
    const line = L.coverageLine({
      status: 'completed',
      scope: 'incremental since `87449b1`',
      changed: 4,
      inspected: 4,
      notInspected: 0,
      nonSource: 71,
      findings: 2,
      counts: { P2: 1, P3: 1 },
      notRechecked: 5,
      source: 'check run 1',
    });
    expect(line).toBe(
      'Coverage: status completed; scope incremental since `87449b1`; changed 4; inspected 4; not inspected 0; non-source 71; complete no; findings 2 (1 P2, 1 P3 bugs); re-checked unknown; not re-checked 5; re-raised unknown; source check run 1.',
    );
    const c = L.parseCoverageLine({ intro: [line], introLines: [3] });
    expect(c?.problems).toEqual([]);
    expect([c?.complete, c?.findings, c?.rechecked, c?.reRaisedRaw]).toEqual(['no', 2, null, 'unknown']);
    expect(L.coverageLine({ status: 'completed', scope: 'whole', changed: 3, inspected: 3, notInspected: 0, findings: 0, reRaised: [], source: 's' })).toContain('complete yes; findings 0;');
    // negative control: nothing known is all unknown, never complete
    const none = L.coverageLine({});
    expect(none).toContain('status unknown; scope unknown;');
    expect(none).toContain('complete unknown;');
    expect(L.parseCoverageLine({ intro: [none], introLines: [1] })?.problems).toEqual(['no source named']);
    expect(L.countsText({ P1: 1, P2: 2, cleanup: 1 })).toBe('1 P1, 2 P2 bugs, 1 cleanup suggestion');
  });
});

// ------------------------------------------------------------------ Graphify's own records (read by `graphify coverage`)

describe('Graphify ledger: coverage from a check run and a summary review', () => {
  // hand-written in the shape of GET …/commits/{sha}/check-runs?check_name=Graphify: never a copy of a real run
  const run1 = (o: Partial<CheckRun> & { summary?: string; text?: string; title?: string }): CheckRun => ({
    id: o.id ?? 2,
    name: 'Graphify',
    head_sha: 'c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4',
    conclusion: o.conclusion ?? 'success',
    output: { title: o.title ?? '4/5 · Review before merging', summary: o.summary ?? '', text: o.text ?? '' },
  });
  const done = run1({
    summary: '**Code review:** the investigation completed.\n\n3 issues found.\n2 P2 · 1 cleanup suggestion\n',
    text: '2 of 12 changed files were not inspected. 1 of 4 earlier findings resolved. 3 not re-checked.',
  });

  it('reads status, counts and severities of the newest finished run, and never the formal verification part', () => {
    const c = L.checkRunCoverage([run1({ id: 1, title: 'Review started for this commit' }), done]);
    expect(c).toMatchObject({ id: 2, status: 'completed', changed: 12, inspected: 10, notInspected: 2, findings: 3, counts: { P2: 2, cleanup: 1 }, rechecked: 4, notRechecked: 3 });
    expect(L.coverageLine({ ...c, scope: 'whole' })).toContain('complete no;'); // two files not inspected
    // "did not finish" inside the formal verification block is not the code review
    const fv = run1({ summary: '**Code review:** the investigation completed.\n<!-- graphify-fv:start -->Graphify did not finish reviewing this commit<!-- graphify-fv:end -->' });
    expect(L.checkRunCoverage([fv])?.status).toBe('completed');
    // negative controls: an unfinished review, a placeholder, a rate limit, no run, and a run that states nothing
    expect(L.checkRunCoverage([run1({ summary: 'Graphify did not finish reviewing this commit. Findings from the part that ran:' })])?.status).toBe('unfinished');
    expect(L.checkRunCoverage([run1({ title: 'Review started for this commit' })])?.pending).toBe(true);
    expect(L.checkRunCoverage([run1({ title: 'New commits not reviewed yet' })])?.status).toBe('rate-limited');
    expect(L.checkRunCoverage([])).toBeNull();
    const silent = L.checkRunCoverage([run1({ summary: 'Something else.' })]);
    expect(silent?.status).toBeUndefined();
    expect(L.coverageLine({ ...silent })).toContain('status unknown;');
  });

  it('counts an unranked bug among the issues found, and names a preexisting one without counting it', () => {
    const c = L.checkRunCoverage([
      run1({
        summary: '1 P2, 1 P3 bugs, 1 unranked · 1 preexisting · 2 cleanup suggestions\n\n5 not re-checked · Review 3',
        text: '**Code review:** the investigation completed. 5 issues found. An unranked list of 9 preexisting notes is elsewhere.',
      }),
    ]);
    expect(c?.counts).toEqual({ P2: 1, P3: 1, unranked: 1, preexisting: 1, cleanup: 2 });
    const counted = Object.entries(c?.counts ?? {}).reduce((n, [k, v]) => n + (k === 'preexisting' ? 0 : (v ?? 0)), 0);
    expect(counted).toBe(c?.findings);
    expect(L.countsText(c?.counts)).toBe('1 P2, 1 P3, 1 unranked bugs, 2 cleanup suggestions, 1 preexisting, not counted');
    expect(L.coverageLine({ ...c, status: c?.status })).toContain('findings 5 (1 P2, 1 P3, 1 unranked bugs, 2 cleanup suggestions, 1 preexisting, not counted);');
    // negative control: the words outside the count line are not counts
    expect(L.checkRunCoverage([run1({ summary: '2 P2 bugs', text: 'An unranked list of 9 preexisting notes.' })])?.counts).toEqual({ P2: 2 });
  });

  it('reads a summary review only while its footer names the commit', () => {
    const body = [
      '10 of 12 changed files inspected.',
      'We didn’t review 5 files that aren’t source code.',
      'Graphify looked for new problems only in what was pushed since the last review (c1c1c1c).',
      '2 earlier findings not re-checked.',
      'Reviewed `c4c4c4c`',
    ].join('\n');
    expect(L.summaryReviewCoverage(body, 'c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4')).toMatchObject({
      inspected: 10,
      changed: 12,
      notInspected: 2,
      nonSource: 5,
      scope: 'incremental since `c1c1c1c`',
      notRechecked: 2,
    });
    expect(L.summaryReviewCoverage(body.replace('only in what was pushed since the last review (c1c1c1c)', 'in it: the whole pull request was reviewed again'), 'c4c4c4c')?.scope).toBe('whole');
    expect(L.summaryReviewCoverage('we only re-checked the open review comments. Reviewed `c4c4c4c`', 'c4c4c4c')).toMatchObject({ incrementalWithoutCommit: true });
    // negative control: rewritten for a newer head, it says nothing about this commit
    expect(L.summaryReviewCoverage(body.replace('Reviewed `c4c4c4c`', 'Reviewed `bbbbbbb`'), 'c4c4c4c')).toBeNull();
  });
});

// ------------------------------------------------------------------ verification by a test run (read by `graphify verify`)

describe('Graphify ledger: verification by a test run', () => {
  const report = (status: string, title = TITLE): VitestReport => ({
    testResults: [
      { status: status === 'passed' ? 'passed' : 'failed', assertionResults: [{ title, fullName: `a ${title}`, status, failureMessages: status === 'failed' ? ['expected 1 to be 2'] : [] }] },
    ],
  });

  it('is conclusive only when the test failed before the fix and passed at HEAD', () => {
    expect(L.verifyOutcome(report('failed'), report('passed'), TITLE)).toMatchObject({ conclusive: true, failures: ['expected 1 to be 2'] });
    // negative controls: passed before, failed at HEAD, skipped, not found, and a file that did not load
    expect(L.verifyOutcome(report('passed'), report('passed'), TITLE).conclusive).toBe(false);
    expect(L.verifyOutcome(report('failed'), report('failed'), TITLE).conclusive).toBe(false);
    expect(L.verifyOutcome(report('skipped'), report('passed'), TITLE).conclusive).toBe(false);
    expect(L.verifyOutcome(report('failed', 'another test'), report('passed'), TITLE).reason).toMatch(/did not run before the fix/);
    const noLoad: VitestReport = { testResults: [{ status: 'failed', message: 'Failed to load url ../src/moved.js', assertionResults: [] }] };
    expect(L.verifyOutcome(noLoad, report('passed'), TITLE).reason).toMatch(/its file did not load: Failed to load url/);
    expect(L.verifyOutcome(null, report('passed'), TITLE).conclusive).toBe(false);
  });

  it('the note it prints is one that rule B accepts', () => {
    const note = L.verifiedNote({ head: 'c4c4c4c4c4', file: 'tests/a.test.ts', title: TITLE, failsAt: 'c2c2c2c2c2' });
    expect(note).toBe(`State: VERIFIED in \`c4c4c4c\` (\`tests/a.test.ts\` "${TITLE}" fails at \`c2c2c2c\`)`);
    const spec = (cls: string): Spec => ({ reviews: [{ pr: 18, sha: 'c1c1c1c', intro: [COV({ findings: 1 }), 'Severity: P18-1 P2.'], rows: [R('P18-1', cls, 'fixed in `c3c3c3c`')] }] });
    const ok = run(spec(`STILL_OPEN ${note}`));
    expect(ok.problems).toEqual([]);
    expect(ok.state('P18-1')).toBe('VERIFIED');
    // negative control: the note for a commit that already has the fix is refused
    expectHas(run(spec(`STILL_OPEN ${L.verifiedNote({ head: 'c4c4c4c', file: 'tests/a.test.ts', title: TITLE, failsAt: 'c3c3c3c' })}`)).problems, /already contains the fix/);
    // a title with a pipe stays one table cell
    expect(L.verifiedNote({ head: 'c4c4c4c', file: 'tests/a.test.ts', title: 'a | b', failsAt: 'c2c2c2c' })).toContain('"a \\| b"');
  });
});

// ------------------------------------------------------------------ metrics

describe('Graphify ledger: metrics', () => {
  it('counts claims once: duplicates and recurring rows are not independent defects', () => {
    const spec: Spec = {
      reviews: [
        {
          pr: 1,
          sha: 'c1c1c1c',
          n: 1,
          intro: [COV({ findings: 3 })],
          rows: [R('T-1', 'STILL_OPEN', WITH_TEST), R('T-2', 'FALSE_POSITIVE'), R('T-3', 'NEEDS_REPRODUCTION', 'x', 'n/a', 'x', 'Not recorded: 4 findings')],
        },
        { pr: 2, sha: 'c4c4c4c', n: 1, intro: [COV({ findings: 2 })], rows: [R('U-1', 'STILL_OPEN; RECURRING of T-1'), R('U-2', 'FALSE_POSITIVE; DUPLICATE of T-2')] },
      ],
      open: ['T-3', 'U-1'],
    };
    const r = run(spec);
    expect(r.problems).toEqual([]);
    const x = L.metrics(r.m);
    expect([x.rows, x.findingsInRows, x.defects]).toEqual([5, 8, 3]);
    expect([x.claimsReal, x.claimsFalse, x.claimsUnconfirmed]).toEqual([1, 1, 1]);
    expect(x.openDefects).toBe(2); // T-1/U-1 reopened, T-3 unconfirmed
    expect(x.reopened).toEqual({ now: 1, ever: 1 });
    expect([x.falsePositiveDefects, x.falsePositiveRows]).toEqual([1, 2]);
    expect(x.awaitingReproduction).toEqual({ rows: 1, findings: 4 });
    const block = L.renderMetrics(x);
    expect(block.startsWith(L.METRICS_BEGIN) && block.endsWith(L.METRICS_END)).toBe(true);
    expect(L.renderMetrics(L.metrics(run(spec).m))).toBe(block); // deterministic
    expect(block).not.toMatch(/\bpass/i);
  });

  it('the committed block equals the generated one; markers once each; a renamed test changes the block (tripwire)', () => {
    const spec = PR1([R('A-4', 'STILL_OPEN', WITH_TEST)]);
    const text = ledger(spec).replace('## Pull request 1', `## Metrics\n\n${L.METRICS_BEGIN}\n${L.METRICS_END}\n\n## Pull request 1`);
    const gen = (t: string, src = sources) => L.renderMetrics(L.metrics(L.model(t, src)));
    const written = L.replaceBlock(text, gen(text));
    expect(L.committedBlock(written)).toBe(gen(written)); // the block does not change the figures it reports
    expect(L.blockProblems(written, sources)).toEqual([]);
    const renamed = (f: string) => (f === 'tests/a.test.ts' ? TESTS[f].replace('keeps the lock', 'holds the lock') : sources(f));
    expect(L.committedBlock(written)).not.toBe(gen(written, renamed)); // negative control: the check fails after a rename
    expect(gen(written, renamed)).toContain('Regression test no longer found: A-4.');
    expect(L.blockProblems(written, renamed)).toEqual(['metrics: the committed block differs from the one this file gives: run `npm run graphify -- report --write`']);
    expect(L.committedBlock(ledger(spec))).toBeNull();
    expect(() => L.replaceBlock(ledger(spec), 'x')).toThrow(/no metrics markers/);
    expect(() => L.committedBlock(`${written}\n${L.METRICS_END}`)).toThrow(/once each/);
    expect(L.blockProblems(`${written}\n${L.METRICS_END}`, sources)).toEqual(['metrics: the metrics markers must appear once each, begin before end']);
  });

  it('quotedTests reads Test "title" in `tests/x` too; metrics count cleanup claims and pull requests with no review', () => {
    const q = L.quotedTests(`Fixed. Test "${TITLE}" in \`tests/a.test.ts\` (fails on \`c1c1c1c\`).`);
    expect(q.map((x) => [x.file, x.titles])).toEqual([['tests/a.test.ts', [TITLE]]]);
    expect(L.quotedTests('a "quoted remark" and then `tests/a.test.ts`').map((x) => x.titles)).toEqual([[]]); // negative control
    // negative control: a case inside a test, quoted before " in `tests/…`", is not a test title
    expect(L.quotedTests('the case "and so is one another run" in `tests/a.test.ts` (a case inside a test, not a test title)').map((x) => x.titles)).toEqual([[]]);
    const spec: Spec = {
      reviews: [{ pr: 3, sha: 'c1c1c1c', intro: [COV()], rows: [R('K-1', 'STILL_OPEN (cleanup)', 'fixed in `c2c2c2c`'), R('K-2', 'STILL_OPEN (cleanup); DUPLICATE of K-1', 'fixed in `c2c2c2c`')] }],
    };
    const x = L.metrics(L.model(ledger(spec).replace('## Open', '## Pull request 2\n\nThe review was skipped.\n\n## Open'), sources));
    expect(x.cleanupsDone).toBe(1); // one claim, two rows
    expect(x.prsWithoutReview).toEqual([2]);
    expect(x.reviewStatus.completed).toBe(1);
  });

  it('rule A is frozen at the baseline: a title added later to an old row is reported; a row it covered then is not', () => {
    const T = (cls: string, ev: string): Spec => ({
      reviews: [{ pr: 7, sha: 'c1c1c1c', intro: [COV()], rows: [R('B-1', cls, ev), R('B-2', 'FIXED_LATER', `fixed in \`c2c2c2c\`; test \`tests/a.test.ts\` "${TITLE}"`)] }],
    });
    const oldTests: Record<string, string> = { 'tests/a.test.ts': `it('${TITLE}', () => {}); it('an old title', () => {});` };
    const base = L.model(ledger(T('FIXED_LATER', 'fixed in `c2c2c2c`; test file `tests/a.test.ts`')), (f) => oldTests[f] ?? null);
    // a Correction appended after the baseline quotes a title for B-1: rule A would now say VERIFIED, with no pre-fix run
    const head = L.model(ledger(T('FIXED_LATER', `fixed in \`c2c2c2c\`; test file \`tests/a.test.ts\`. Correction: test \`tests/a.test.ts\` "${TITLE}"`)), sources);
    expect(head.byId.get('B-1')?.state).toBe('VERIFIED');
    expect(L.ruleAGrowth(base, head)).toEqual(['B-1']);
    expect(L.ruleAGrowth(base, base)).toEqual([]); // negative control: B-2 was rule A at the baseline
  });
});

// ------------------------------------------------------------------ the real ledger's history from the baseline

/**
 * The baseline: the commit that added the Metrics block. Rule A (a fix and a quoted test found at HEAD) is frozen here,
 * and every version of the ledger from here on is append-only against HEAD. Pull requests are merged with merge
 * commits, so the SHA stays in the history of `main`.
 */
const BASELINE = '2183879afec310b0f5123ce487a21c5a70e1535f';

/** How the rows of an older ledger version were rewritten in `head`: rows are appended to, never changed or removed. */
function rewrites(older: string, head: string): string[] {
  const now = new Map(L.rows(head).map((r) => [r.id, r]));
  const out: string[] = [];
  for (const r of L.rows(older)) {
    const h = now.get(r.id);
    if (!h) {
      out.push(`${r.id}: row removed`);
      continue;
    }
    if (h.whereRaw !== r.whereRaw) out.push(`${r.id}: Where changed`);
    if (h.finding !== r.finding) out.push(`${r.id}: Finding changed`);
    for (const k of ['classification', 'evidence', 'thread'] as const) if (!h[k].startsWith(r[k])) out.push(`${r.id}: ${k} not only appended to`);
    if (h.resolved !== r.resolved && !(r.resolved === 'no' && h.resolved === 'yes')) out.push(`${r.id}: Resolved ${r.resolved} -> ${h.resolved}`);
  }
  return out;
}

describe('Graphify ledger: history from the baseline (needs the git history; CI checks out all of it)', () => {
  const isShallow = shallow();
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 2 ** 20 });

  it('rewrites: an append is fine; a removed row, a changed Finding, an edited Evidence or a reopened thread is reported', () => {
    const older = ledger({
      reviews: [{ pr: 7, sha: 'c1c1c1c', intro: [COV({ findings: 2 })], rows: [R('B-1', 'STILL_OPEN', 'fixed in `c2c2c2c`', 'yes', '`src/a.ts`:1', 'x'), R('B-2', 'FALSE_POSITIVE')] }],
    });
    const rowsOf = (b1: string[], b2: string[] | null) => ledger({ reviews: [{ pr: 7, sha: 'c1c1c1c', intro: [COV({ findings: 2 })], rows: [b1, ...(b2 ? [b2] : [])] }] });
    expect(rewrites(older, rowsOf(R('B-1', 'STILL_OPEN Later: FIXED_LATER in `c3c3c3c`', 'fixed in `c2c2c2c`. Correction: y', 'yes', '`src/a.ts`:1', 'x'), R('B-2', 'FALSE_POSITIVE')))).toEqual([]);
    expect(rewrites(older, rowsOf(R('B-1', 'STILL_OPEN', 'fixed in `c2c2c2c`', 'yes', '`src/a.ts`:1', 'x'), null))).toEqual(['B-2: row removed']);
    expect(rewrites(older, rowsOf(R('B-1', 'STILL_OPEN', 'fixed in `c2c2c2c`', 'yes', '`src/a.ts`:1', 'y'), R('B-2', 'FALSE_POSITIVE')))).toEqual(['B-1: Finding changed']);
    expect(rewrites(older, rowsOf(R('B-1', 'STILL_OPEN', 'fixed in `c9c9c9c`', 'yes', '`src/a.ts`:1', 'x'), R('B-2', 'FALSE_POSITIVE')))).toEqual(['B-1: evidence not only appended to']);
    expect(rewrites(older, rowsOf(R('B-1', 'STILL_OPEN', 'fixed in `c2c2c2c`', 'no', '`src/a.ts`:1', 'x'), R('B-2', 'FALSE_POSITIVE')))).toEqual(['B-1: Resolved yes -> no']);
  });

  it.skipIf(isShallow)('the baseline is the commit that added the Metrics block, and an ancestor of HEAD', () => {
    const added = git('log', '--reverse', '--format=%H', '-S', L.METRICS_BEGIN, 'HEAD', '--', LEDGER).split('\n').filter(Boolean);
    expect(added[0]).toBe(BASELINE);
    expect(() => git('merge-base', '--is-ancestor', BASELINE, 'HEAD')).not.toThrow();
  });

  it.skipIf(isShallow)('every version of the ledger from the baseline on is append-only against HEAD', () => {
    const head = fs.readFileSync(LEDGER, 'utf8');
    const versions = [BASELINE, ...git('rev-list', '--ancestry-path', `${BASELINE}..HEAD`, '--', LEDGER).split('\n').filter(Boolean)];
    const texts = versions.map((c) => git('show', `${c}:${LEDGER}`)).filter((t) => t.includes(L.METRICS_BEGIN));
    expect(texts.length).toBeGreaterThanOrEqual(1);
    expect(texts.flatMap((t, i) => rewrites(t, head).map((p) => `${versions[i].slice(0, 7)}: ${p}`))).toEqual([]);
    // negative control: the baseline version against a HEAD whose P15-4 Evidence lost its Correction
    const p154 = L.rows(head).find((r) => r.id === 'P15-4');
    expect(p154?.evidence).toContain('Correction:');
    const cut = head.replace(/ Correction: `dfce8ea` renamed the test[^|]*/, '');
    expect(cut).not.toBe(head);
    expect(rewrites(git('show', `${BASELINE}:${LEDGER}`), cut)).toEqual(['P15-4: evidence not only appended to']);
  });

  it.skipIf(isShallow)('rule A is frozen at the baseline: no row is VERIFIED by rule A at HEAD that was not at the baseline', () => {
    const cache = new Map<string, string | null>();
    const baseFiles = new Set(git('ls-tree', '-r', '--name-only', BASELINE).split('\n').filter(Boolean));
    const baseSources = (f: string) => {
      if (!cache.has(f)) cache.set(f, baseFiles.has(f) ? git('show', `${BASELINE}:${f}`) : null);
      return cache.get(f) ?? null;
    };
    const base = L.model(git('show', `${BASELINE}:${LEDGER}`), baseSources);
    const files = tracked();
    const headSources = (f: string) => (files.has(f) ? fs.readFileSync(f, 'utf8') : null);
    const text = fs.readFileSync(LEDGER, 'utf8');
    expect(base.rows.filter((r) => r.ruleA).length).toBeGreaterThan(70); // the baseline's own test files were read
    expect(L.ruleAGrowth(base, L.model(text, headSources))).toEqual([]);
    // negative control: a title quoted later on G7-10 (FIXED, its test file named but no title) would grow rule A
    const line = text.split('\n').find((l) => l.startsWith('| G7-10 |')) ?? '';
    const at = line.lastIndexOf(' | ', line.lastIndexOf(' | ') - 1);
    const quoted = `${line.slice(0, at)} Correction: \`tests/graphify-ledger.test.ts\` "nextId gives the next P<pr>-<n> of a pull request"${line.slice(at)}`;
    expect(L.ruleAGrowth(base, L.model(text.replace(line, quoted), headSources))).toEqual(['G7-10']);
  });
});

// ------------------------------------------------------------------ what the ledger says about one commit

describe('Graphify ledger: the line for one commit', () => {
  const spec: Spec = {
    reviews: [
      { pr: 18, n: 1, sha: 'c1c1c1c', intro: [COV({ findings: 1, scope: 'incremental since `aaaaaaa`', complete: 'no' }), 'Severity: P18-1 P1.'], rows: [R('P18-1', 'STILL_OPEN')] },
      { pr: 18, n: 2, sha: 'c2c2c2c', intro: ['Graphify reported 0 findings.'], rows: [] },
    ],
    open: ['P18-1'],
  };
  const text = ledger(spec);

  it('says what is recorded for a reviewed commit, and that nothing is for another one; never "pass"', () => {
    expect(L.graphifyLedgerLine(text, 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1')).toBe(
      'ledger: review of `c1c1c1c` recorded (pull request 18, review 1; coverage partial; 1 finding); open claims 1 (high-risk 1, severity unknown 0)',
    );
    expect(L.graphifyLedgerLine(text, 'c2c2c2c')).toBe(
      'ledger: review of `c2c2c2c` recorded (pull request 18, review 2; coverage not recorded; 0 findings); open claims 1 (high-risk 1, severity unknown 0)',
    );
    expect(L.graphifyLedgerLine(text, 'c3c3c3c')).toBe('ledger: no review of `c3c3c3c` recorded; open claims 1 (high-risk 1, severity unknown 0)');
    for (const sha of ['c1c1c1c', 'c2c2c2c', 'c3c3c3c']) expect(L.graphifyLedgerLine(text, sha)).not.toMatch(/pass|complete\b/i);
    // negative control: an abbreviation that is not a SHA is refused, not matched against every review
    expect(() => L.graphifyLedgerLine(text, 'c1')).toThrow(/not a SHA/);
    expect(L.reviewOf(L.model(text, sources), 'c1c1c1c')?.n).toBe(1);
  });
});

// ------------------------------------------------------------------ the CLI

describe('npm run graphify', () => {
  // CI checks out full history (ci.yml, fetch-depth: 0); in a shallow clone the git rules cannot run
  const isShallow = shallow();

  it('check: the real ledger has no problem, with the git rules run (a shallow clone skips them and exits 3)', () => {
    if (process.env.CI) expect(isShallow, 'CI needs full git history for the git rules').toBe(false);
    const r = cli(['check']);
    expect(r.status, r.stdout + r.stderr).toBe(isShallow ? 3 : 0);
    expect(r.stdout).toMatch(isShallow ? /0 problems .* git rules skipped/ : /^graphify check: 0 problems in \d+ rows and \d+ reviews; git rules run at HEAD [0-9a-f]{7}\.\n$/);
  });

  // a fixture whose rows name no commit, so the git rules have nothing to look up
  const clean: Spec = {
    reviews: [
      {
        pr: 7,
        sha: 'c1c1c1c',
        intro: [COV({ findings: 2 })],
        rows: [R('CH-1', 'not recorded (summary)', 'x', 'n/a', '`src/a.ts`:1, `foo`', 'the lock is taken over while its owner is alive'), R('D-1', 'FALSE_POSITIVE')],
      },
      { pr: 6, sha: 'c2c2c2c', intro: [COV({ findings: 3 })], rows: [R('H-1', 'not recorded (summary)'), R('C-24 item 9', 'not recorded (summary)'), R('E-1', 'FALSE_POSITIVE')] },
    ],
    open: ['CH-1', 'H-1', 'C-24 item 9'],
  };

  it.skipIf(isShallow)('check: a problem exits 1, and the git rules catch a fix commit that is not in this history', () => {
    expect(cli(['check', '--ledger', tmpFile('ledger.md', ledger(clean))]).status).toBe(0);
    const r = cli(['check', '--ledger', tmpFile('ledger.md', ledger({ ...clean, open: ['CH-1'] }))]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('H-1 is DETECTED, but not listed under Open');
    const fixedIn = (sha: string) => {
      const [pr7, pr6] = clean.reviews;
      const row = R('F-1', 'STILL_OPEN', `fixed in \`${sha}\``, 'n/a', '`src/f.ts`:1', 'an unrelated defect');
      return tmpFile('ledger.md', ledger({ ...clean, reviews: [{ ...pr7, intro: [COV({ findings: 3 })], rows: [...pr7.rows, row] }, pr6] }));
    };
    const head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
    const ok = cli(['check', '--ledger', fixedIn(head)]);
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    // negative control: the same row with a commit this history does not have
    const missing = cli(['check', '--ledger', fixedIn('0000000')]);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toMatch(/F-1: fix commit 0000000 is not in this history/);
  });

  it('check: outside a git checkout the git rules are skipped and the run is not complete (exit 3, not 0)', () => {
    const good = tmpFile('ledger.md', ledger(clean));
    const outside = cli(['check', '--ledger', good], { cwd: path.dirname(good) });
    expect(outside.status, outside.stdout + outside.stderr).toBe(3);
    expect(outside.stdout).toMatch(/0 problems .*git rules skipped: .*not a complete check/);
    // negative control: a problem still exits 1 there
    expect(cli(['check', '--ledger', tmpFile('ledger.md', ledger({ ...clean, open: ['CH-1'] }))], { cwd: path.dirname(good) }).status).toBe(1);
  });

  it.skipIf(isShallow)('report: --write fills the markers only from a ledger with no problem, and --check compares', () => {
    const withMarkers = (spec: Spec) => ledger(spec).replace('## Pull request 7', `## Metrics\n\n${L.METRICS_BEGIN}\n${L.METRICS_END}\n\n## Pull request 7`);
    const file = tmpFile('ledger.md', withMarkers(clean));
    expect(cli(['report', '--check', '--ledger', file]).status).toBe(1);
    const w = cli(['report', '--write', '--ledger', file]);
    expect(w.status, w.stdout + w.stderr).toBe(0);
    expect(cli(['report', '--check', '--ledger', file]).status).toBe(0);
    expect(cli(['check', '--ledger', file]).status).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toContain('| Open | 3 claims, 3 rows,');
    // negative controls: a ledger with a problem is not written, and a changed ledger no longer matches its block
    const broken = tmpFile('ledger.md', withMarkers({ ...clean, open: ['CH-1'] }));
    const before = fs.readFileSync(broken, 'utf8');
    const refused = cli(['report', '--write', '--ledger', broken]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/not written: the ledger has 2 problem/);
    expect(fs.readFileSync(broken, 'utf8')).toBe(before);
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('| D-1 | `src/a.ts`:1, `foo` | something wrong | FALSE_POSITIVE |', '| D-1 | `src/a.ts`:1, `foo` | something wrong | not recorded (summary) |'),
    );
    expect(cli(['report', '--check', '--ledger', file]).status).toBe(1);
    expect(cli(['check', '--ledger', file]).stdout).toContain('metrics: the committed block differs');
  });

  it('status, match and next-id read the ledger; usage errors exit 2', () => {
    const file = tmpFile('ledger.md', ledger(clean));
    const s = cli(['status', '--ledger', file]);
    expect(s.status).toBe(0);
    expect(s.stdout).toContain('Open claims: 3');
    expect(s.stdout).toMatch(/HEAD [0-9a-f]{7}: ledger: no review of `[0-9a-f]{7}` recorded; open claims 3/);
    expect(s.stdout).not.toMatch(/\bpass/i);
    const json = JSON.parse(cli(['status', '--json', '--ledger', file]).stdout) as { open: { root: string }[]; latestReviews: { pr: number; coverage: string }[] };
    expect(json.open.map((d) => d.root)).toEqual(['CH-1', 'H-1', 'C-24 item 9']);
    expect(json.latestReviews.map((v) => v.pr)).toEqual([7, 6]);
    const m = cli(['match', '--file', 'src/a.ts', '--symbol', 'foo', '--claim', 'the lock is taken over while the owner is alive', '--ledger', file]);
    expect(m.status).toBe(0);
    expect(m.stdout).toMatch(/score 3: CH-1 DETECTED .*same file, same symbol, claim words/);
    expect(cli(['match', '--file', 'src/a.ts', '--ledger', file]).stdout).toMatch(/Claims whose rows name src\/a\.ts: 5\n {2}CH-1 DETECTED \(open\)/);
    expect(cli(['next-id', '7', '--ledger', file]).stdout).toBe('P7-1\n');
    for (const args of [['next-id', 'x'], ['match'], ['nope'], ['report', '--write', '--check'], ['verify', 'Q-1', '--ledger', file], ['verify', 'D-1', '--ledger', file], ['coverage', 'not-a-sha']]) {
      const r = cli(args);
      expect(r.status, `${args.join(' ')}: ${r.stderr}`).toBe(2);
      expect(r.stderr).toMatch(/^graphify: /);
    }
    expect(cli(['verify', 'D-1', '--ledger', file]).stderr).toContain('D-1 is FALSE_POSITIVE: only a FIXED row is verified by a test run');
  });

  it('orders its output the same under any locale (Czech collation sorts "CH" after "H")', () => {
    const file = tmpFile('ledger.md', ledger(clean));
    const env = (locale: string) => ({ ...process.env, LANG: locale, LC_ALL: locale });
    for (const args of [
      ['status', '--ledger', file],
      ['status', '--json', '--ledger', file],
      ['match', '--file', 'src/a.ts', '--ledger', file],
    ]) {
      const c = cli(args, { env: env('C') });
      const cs = cli(args, { env: env('cs_CZ.UTF-8') });
      expect(c.status).toBe(0);
      expect(cs.stdout).toBe(c.stdout);
    }
    // negative control: the fixture's IDs do sort differently by locale, so a locale-dependent sort would be caught
    const sorted = (locale: string) =>
      spawnSync(process.execPath, ['-e', "console.log(['H-1', 'CH-1', 'D-1'].sort((a, b) => a.localeCompare(b)).join(' '))"], { encoding: 'utf8', env: env(locale) }).stdout.trim();
    expect(sorted('C')).toBe('CH-1 D-1 H-1');
    expect(sorted('cs_CZ.UTF-8')).toBe('D-1 H-1 CH-1');
  });
});
