/**
 * The Graphify review ledger (docs/reviews/GRAPHIFY_LEDGER.md, CLAUDE.md "Graphify findings") read as data, with no
 * I/O: `scripts/graphify.mjs` (the CLI) and `tests/graphify-ledger.test.ts` import it. From the text of the ledger and
 * the tracked test files only, it derives:
 *   - the rows, reviews and Open and Recurring claims tables (the parser that used to live in the test),
 *   - each row's classification history (the initial note, `Later:` notes, `State:` notes, relation clauses),
 *   - each row's lifecycle state (DETECTED, TRIAGED, IN_PROGRESS, FIXED, VERIFIED, REOPENED, ACCEPTED_RISK,
 *     FALSE_POSITIVE) and the kind of evidence that verifies it,
 *   - claims: a row together with the rows that repeat it (DUPLICATE of, RECURRING of, "same claim"; never SIMILAR to),
 *   - the per-review Coverage and Severity lines,
 *   - the metrics and their generated Markdown block,
 *   - every problem of the file: the format rules (`formatProblems`) and the lifecycle, relation, coverage and
 *     recurrence rules (`lifecycleProblems`).
 * Nothing here is stored besides the ledger: states, claims and metrics are computed from it on every run. Text in,
 * data out: no network and no git (checks that need git take functions in `ctx`), and no dependency.
 */

// ---------------------------------------------------------------- vocabulary

/** The classifications of CLAUDE.md; a row may combine two ("FALSE_POSITIVE; DUPLICATE of G7-36"). */
export const CLASSIFICATIONS = ['FIXED_LATER', 'STILL_OPEN', 'FALSE_POSITIVE', 'DUPLICATE', 'SUPERSEDED_BY_REFACTOR', 'NEEDS_REPRODUCTION', 'STALE_REVIEW_OR_INDEX'];
/** The lifecycle states (owner's list). */
export const STATES = ['DETECTED', 'TRIAGED', 'IN_PROGRESS', 'FIXED', 'VERIFIED', 'REOPENED', 'ACCEPTED_RISK', 'FALSE_POSITIVE'];
/** States that are written as a `State:` note; every other state is derived and may not be written. */
export const EXPLICIT_STATES = ['IN_PROGRESS', 'VERIFIED', 'ACCEPTED_RISK'];
/** States in which a finding needs work or a decision: exactly the rows the Open table lists (with Resolved = no). */
export const OPEN_STATES = ['DETECTED', 'TRIAGED', 'IN_PROGRESS', 'REOPENED'];
/** Severity values of the Severity line (Graphify's priority, as reported). */
export const SEVERITIES = ['P0', 'P1', 'P2', 'P3', 'cleanup', 'unknown'];
export const HIGH_RISK = ['P0', 'P1'];

/** The header of a table of findings, one table per review round. */
export const FINDING_HEADER = ['ID', 'Where', 'Finding (own words)', 'Classification', 'Evidence', 'Thread', 'Resolved'];
/** G7-12, H6-3, C-24 item 7, PR3#2, R8-P1-production-447. */
export const ID_RE = /^[A-Z][A-Za-z0-9]*(?:[-#][A-Za-z0-9]+)*(?: item \d+)?$/;
export const SHA_RE = /^[0-9a-f]{7,40}$/;
/** The fix commits a row names: "fixed in `abc1234`", "fix `abc1234`", "fixed in `a` and `b`", "fixed in `a` (…), `b`". */
const FIX_RE_G = /\b[Ff]ix(?:ed)?(?: in)?:? `([0-9a-f]{7,40})`((?:\s*(?:\([^)]*\))?\s*(?:,|and)\s*`[0-9a-f]{7,40}`)*)/g;
/**
 * A correction that takes commits out of a row's fixes (rule 6): "Correction: not a fix of this finding: `abc1234` and
 * `def5678`". It is for an Evidence note that says "fixed in" about another defect, such as a follow-up outside the
 * finding: read as a fix of the row, its commits would make the recurrence rules wait for a commit that the row's own
 * fix never needed (a DUPLICATE that holds after the row's fix would no longer have to be RECURRING).
 */
const NOT_FIX_RE_G = /Correction: not a fix of this finding: (`[0-9a-f]{7,40}`(?:(?:,\s*|,?\s+and\s+)`[0-9a-f]{7,40}`)*)/g;
/** Two spellings of one commit (a short and a long SHA). */
const sameCommit = (a, b) => a.startsWith(b) || b.startsWith(a);
/**
 * A later note: "FIXED_LATER in `abc1234`" (the commit that changed the outcome) or "FALSE_POSITIVE at `abc1234`" (the
 * commit whose code the evidence was taken at), optionally followed by "; DUPLICATE of <id>".
 */
export const LATER_RE = /^([A-Z_]+) (in|at) `([0-9a-f]{7,40})`/;
/** A state note: "VERIFIED in `abc1234` (<reference>)". */
export const STATE_RE = /^([A-Z_]+) (in|at) `([0-9a-f]{7,40})`(?:\s*\((.*)\))?\s*$/;

/** First pull request from which the forward-only rules apply (new rows only; history is grandfathered). */
export const FORWARD_FROM_PR = 18;

/** The commit that added the Metrics block: rule A (a fix and a quoted test found at HEAD, pull requests 1 to 17) is frozen here. */
export const RULE_A_BASELINE_COMMIT = '2183879afec310b0f5123ce487a21c5a70e1535f';
/**
 * The rows that rule A made VERIFIED at the baseline, computed there from the baseline's ledger and its own test files
 * (`model(<ledger at the baseline>, <its test files>, { ruleA: 'any' })`); the history test of tests/graphify-ledger.test.ts
 * recomputes it from git and fails when it differs. Rule A applies to these rows only: a title quoted later on another
 * row (a Correction, an Evidence note) never makes it VERIFIED, and such a row is verified by a State note (rule B).
 */
export const RULE_A_BASELINE = Object.freeze([
  ...['P15-8', 'P15-10', 'P15-11', 'P15-4', 'P15-5', 'P15-3', 'P15-2', 'P11-2', 'R15-2', 'R14-1', 'R14-2', 'R14-8', 'R14-5', 'R13-2', 'R13-3', 'R12-2'],
  ...['S11-3', 'S11-4', 'G7-40', 'G7-37', 'G7-39', 'G7-33', 'G7-35', 'R8-runner-119', 'G7-28', 'G7-29', 'PR7-4', 'G7-24', 'PR7-1', 'PR7-2', 'G7-15'],
  ...['G7-16', 'G7-18', 'G7-11', 'G7-12', 'C-18', 'C-19', 'G7-1', 'G7-4', 'G7-2', 'G7-3', 'C-15', 'H6-7', 'H6-8', 'H6-5', 'H6-6', 'H6-3', 'H6-4', 'H6-1'],
  ...['H6-2', 'C-8', 'C-9', 'H3-1', 'PR3#3', 'PR3#4', 'PR3#6', 'H1-1', 'H1-2', 'H1-3', 'H1-4', 'H1-5', 'H1-6', 'C-24 item 19', 'C-24 item 20'],
  ...['C-24 item 17', 'PR1-1', 'PR1-2', 'C-24 item 11', 'C-24 item 12', 'C-24 item 13', 'C-24 item 7', 'C-24 item 9', 'C-24 item 10', 'C-24 item 4'],
  ...['C-24 item 6', 'C-24 item 21'],
]);

/**
 * What the real ledger must already record for every review and claim row. The Relation column of "Recurring claims"
 * and the Coverage lines are required from the change that writes them for the whole file on; until then a missing one
 * is no problem. The Relation column is written for every row, a Coverage line for every review and a Severity line for
 * every review of pull request 18 on that has rows (`requireCoverage` requires both). `reconcile` compares the findings
 * Graphify counted with the rows only once every review states its count, so it is always on.
 */
export const LEDGER_REQUIREMENTS = Object.freeze({ requireCoverage: true, requireRelation: true, reconcile: true });

// ---------------------------------------------------------------- Markdown tables

/** The cells of a Markdown table row, split at each `|` that is not escaped as `\|`. */
export function cells(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (line[i] === '|') {
      out.push(cur.trim());
      cur = '';
    } else cur += line[i];
  }
  out.push(cur.trim());
  return out.slice(1, -1);
}

/** Every table of a Markdown text, with the heading and section it is under and the line of each row. */
export function tables(text) {
  const out = [];
  let heading = '';
  let section = '';
  let headingLine = 0;
  let table;
  text.split('\n').forEach((ln, i) => {
    const h = /^(#{1,6})\s+(.*)$/.exec(ln);
    if (h) {
      heading = h[2].trim();
      headingLine = i + 1;
      if (h[1].length <= 2) section = heading;
      table = undefined;
    } else if (!ln.startsWith('|')) {
      table = undefined;
    } else if (!table) {
      table = { heading, headingLine, section, header: cells(ln), rows: [], line: i + 1 };
      out.push(table);
    } else if (!/^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(ln)) {
      table.rows.push({ line: i + 1, cells: cells(ln) });
    }
  });
  return out;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------- sections and reviews

/** Every `### Review …` subsection of a `## Pull request N` section, with its intro lines (not its table). */
export function reviews(text) {
  const lines = text.split('\n');
  const out = [];
  let pr = null;
  let cur = null;
  lines.forEach((ln, i) => {
    const h2 = /^##\s+(.*)$/.exec(ln);
    const h3 = /^###\s+(.*)$/.exec(ln);
    if (h2 && !ln.startsWith('###')) {
      const m = /^Pull request (\d+)$/.exec(h2[1].trim());
      pr = m ? Number(m[1]) : null;
      cur = null;
      return;
    }
    if (h3) {
      const m = /^Review(?: (\d+))? of `([0-9a-f]{7,40})`/.exec(h3[1].trim());
      cur = pr !== null && m ? { pr, n: m[1] ? Number(m[1]) : 1, sha: m[2], heading: h3[1].trim(), line: i + 1, intro: [], introLines: [] } : null;
      if (cur) out.push(cur);
      return;
    }
    if (cur && !ln.startsWith('|')) {
      cur.intro.push(ln);
      cur.introLines.push(i + 1);
    }
  });
  for (const r of out) {
    const t = r.intro.join(' ').replace(/\s+/g, ' ');
    r.fullSha = /Reviewed SHA `([0-9a-f]{40})`/.exec(t)?.[1] ?? null;
    const rep = /Graphify reported (\d+|one|no) findings?/.exec(t);
    r.reportedProse = rep ? (rep[1] === 'one' ? 1 : rep[1] === 'no' ? 0 : Number(rep[1])) : /No findings\./.test(t) ? 0 : null;
    r.coverage = parseCoverageLine(r);
    r.severity = parseSeverityLine(r);
    r.legacyCoverage = legacyCoverage(t);
  }
  return out;
}

// ---------------------------------------------------------------- new review record lines

/**
 * `Coverage: status <s>; scope <whole|incremental since `sha`|unknown>; changed <n>; inspected <n>; not inspected <n>;
 * non-source <n>; complete <yes|no|unknown>; findings <n>[ (<a> bugs, <b> cleanups)]; re-checked <n>;
 * not re-checked <n>; re-raised <ids|none|unknown>; source <text>.` Numbers may be `unknown`, never guessed.
 */
export const COVERAGE_FIELDS = ['status', 'scope', 'changed', 'inspected', 'not inspected', 'non-source', 'complete', 'findings', 're-checked', 'not re-checked', 're-raised', 'source'];
/** `unknown` when no source says how the code review ended: a review that posted findings may still be unfinished (81af4c7). */
export const REVIEW_STATUS = ['completed', 'unfinished', 'failed', 'skipped', 'rate-limited', 'unknown'];

/**
 * `complete` is derived, and the written value must equal it: yes only for a finished whole review with nothing left
 * out, and never when Graphify's own coverage flag (named in the source) says incomplete.
 */
export function expectedComplete(c) {
  if (c.graphifyFlag === 'incomplete') return 'no';
  if (c.status === 'completed' && c.scope === 'whole' && c.notInspected === 0) return 'yes';
  if (['unfinished', 'failed', 'skipped', 'rate-limited'].includes(c.status) || /^incremental/.test(c.scope ?? '') || (typeof c.notInspected === 'number' && c.notInspected > 0)) return 'no';
  return 'unknown';
}

export function parseCoverageLine(review) {
  const idx = review.intro.findIndex((l) => l.startsWith('Coverage: '));
  if (idx < 0) return null;
  const line = review.intro[idx];
  const body = line.slice('Coverage: '.length).replace(/\.\s*$/, '');
  const parts = body.split(/;\s*/);
  const fields = {};
  const problems = [];
  parts.forEach((p, i) => {
    const name = COVERAGE_FIELDS.find((f) => p === f || p.startsWith(f + ' '));
    if (!name) return problems.push(`"${p}" is not a coverage field`);
    if (COVERAGE_FIELDS.indexOf(name) !== i) problems.push(`field "${name}" out of order`);
    fields[name] = p.slice(name.length).trim();
  });
  for (const f of COVERAGE_FIELDS) if (!(f in fields)) problems.push(`no "${f}"`);
  const num = (v) => (v === 'unknown' ? null : /^\d+$/.test(v ?? '') ? Number(v) : NaN);
  const c = {
    line: review.introLines[idx],
    raw: line,
    status: fields.status,
    scope: fields.scope,
    changed: num(fields.changed),
    inspected: num(fields.inspected),
    notInspected: num(fields['not inspected']),
    nonSource: num(fields['non-source']),
    complete: fields.complete,
    findings: num((fields.findings ?? '').split(' ')[0]),
    findingsDetail: fields.findings,
    rechecked: num(fields['re-checked']),
    notRechecked: num(fields['not re-checked']),
    reRaised: fields['re-raised'] === 'none' || fields['re-raised'] === 'unknown' ? [] : splitIds(fields['re-raised'] ?? ''),
    reRaisedRaw: fields['re-raised'],
    source: fields.source,
    problems,
  };
  if (c.status && !REVIEW_STATUS.includes(c.status)) problems.push(`status "${c.status}" is not one of ${REVIEW_STATUS.join(', ')}`);
  if (c.scope && !/^(whole|unknown|incremental since `[0-9a-f]{7,40}`)$/.test(c.scope)) problems.push(`scope "${c.scope}"`);
  for (const k of ['changed', 'inspected', 'notInspected', 'nonSource', 'findings', 'rechecked', 'notRechecked']) if (Number.isNaN(c[k])) problems.push(`${k} is neither a number nor unknown`);
  // what Graphify's own coverage flag says (its review tool), when the source names it: "Graphify coverage flag incomplete"
  const flag = /\bGraphify coverage flag (complete|incomplete)\b/.exec(c.source ?? '')?.[1];
  if (flag) c.graphifyFlag = flag;
  if (c.complete && !['yes', 'no', 'unknown'].includes(c.complete)) problems.push(`complete "${c.complete}"`);
  else if (c.complete === 'yes' && flag === 'incomplete') problems.push('complete yes, but Graphify coverage flag incomplete: Graphify itself says the review left code out');
  else if (c.complete === 'yes' && (c.scope !== 'whole' || c.notInspected !== 0 || c.status !== 'completed')) problems.push('complete yes needs status completed, scope whole and not inspected 0');
  else if (c.complete && c.complete !== expectedComplete(c))
    problems.push(`complete ${c.complete}, but status, scope and not inspected give ${expectedComplete(c)} (a partial review is never "unknown" or "yes")`);
  if (c.changed !== null && c.inspected !== null && c.notInspected !== null && !Number.isNaN(c.changed) && c.inspected + c.notInspected !== c.changed)
    problems.push(`inspected ${c.inspected} + not inspected ${c.notInspected} is not changed ${c.changed}`);
  if (!c.source || c.source === 'unknown') problems.push('no source named');
  return c;
}

/** `Severity: P15-7 P2, P15-8 P2, P15-9 unknown.` One entry per row of the review's table. */
export function parseSeverityLine(review) {
  const idx = review.intro.findIndex((l) => l.startsWith('Severity: '));
  if (idx < 0) return null;
  const body = review.intro[idx].slice('Severity: '.length).replace(/\.\s*$/, '');
  const map = new Map();
  const problems = [];
  for (const part of body.split(/,\s*/)) {
    const m = /^(.+) (\S+)$/.exec(part.trim());
    if (!m || !SEVERITIES.includes(m[2])) problems.push(`"${part}" is not "<id> <severity>" (severity one of ${SEVERITIES.join(', ')})`);
    else if (map.has(m[1])) problems.push(`${m[1]} has two entries (${map.get(m[1])} and ${m[2]})`);
    else map.set(m[1], m[2]);
  }
  return { line: review.introLines[idx], map, problems };
}

/** What the free prose of a review intro says about coverage (report only: the migration writes Coverage lines). */
export function legacyCoverage(t) {
  const o = {};
  let m;
  if ((m = /inspected (\d+) of (\d+) changed(?: source)? files?/.exec(t))) [o.inspected, o.changed] = [Number(m[1]), Number(m[2])];
  if ((m = /(\d+) of (\d+) changed files were not inspected/.exec(t))) [o.notInspected, o.changed] = [Number(m[1]), Number(m[2])];
  if ((m = /\((\d+) not read/.exec(t))) o.notInspected = Number(m[1]);
  if ((m = /read (\d+) of the (\d+) changed files/.exec(t))) [o.inspected, o.changed] = [Number(m[1]), Number(m[2])];
  if ((m = /\((\d+) of (\d+) changed source files?\)/.exec(t))) [o.inspected, o.changed] = [Number(m[1]), Number(m[2])];
  if ((m = /(\d+) of (\d+) changed source file/.exec(t))) [o.inspected, o.changed] = [Number(m[1]), Number(m[2])];
  if ((m = /(\d+|three|ten) earlier findings? (?:were |was )?marked as not re-checked|marked (\d+) earlier findings? as not re-checked/.exec(t)))
    o.notRechecked = Number(m[1] ?? m[2]) || { three: 3, ten: 10 }[m[1]];
  if (/coverage complete/.test(t)) o.complete = 'yes';
  if (/coverage incomplete|stopped early/.test(t)) o.complete = 'no';
  if (/(\d+) non-source files not reviewed|the (\d+) non-source files/.test(t)) o.nonSource = Number(/(\d+) non-source/.exec(t)[1]);
  if (/re-checked only the open review comments|reviewed only what changed since/.test(t)) o.scope = 'incremental';
  return Object.keys(o).length ? o : null;
}

// ---------------------------------------------------------------- rows and their history

const splitIds = (s) =>
  s
    .split(/,|\band\b|\//)
    .map((x) => x.trim())
    .filter(Boolean);

/** Relation clauses of one note: DUPLICATE of, RECURRING of, SIMILAR to, and the legacy "(also of …)" / "the same finding as". */
export function relations(note) {
  const rel = { DUPLICATE: [], RECURRING: [], SIMILAR: [], legacy: [] };
  for (const m of note.matchAll(/\b(DUPLICATE|RECURRING) of ([^;(]*)(?:\(also of ([^)]*)\))?/g)) {
    rel[m[1]].push(...splitIds(m[2]));
    if (m[3]) rel.legacy.push(...splitIds(m[3]));
  }
  for (const m of note.matchAll(/\bSIMILAR to ([^;(]*)/g)) rel.SIMILAR.push(...splitIds(m[1]));
  for (const m of note.matchAll(/\(the same finding as ([^)]*)\)/g)) rel.legacy.push(...splitIds(m[1]));
  return rel;
}

/** The Classification cell as an ordered history: the initial note, then each `Later:` and `State:` note. */
export function history(cell) {
  const parts = cell.split(/\s*\b(?=(?:Later|State): )/);
  return parts.map((p, i) => {
    const kind = i === 0 ? 'initial' : p.startsWith('Later: ') ? 'later' : 'state';
    const body = kind === 'initial' ? p : p.slice(p.indexOf(': ') + 2);
    const e = { kind, text: body, rel: relations(body) };
    if (kind === 'initial') {
      e.unrecorded = body.startsWith('not recorded');
      e.cls = e.unrecorded ? 'NOT_RECORDED' : primaryClass(body);
    } else if (kind === 'later') {
      const m = LATER_RE.exec(body);
      e.cls = m ? primaryClass(body) : null;
      e.prep = m?.[2];
      e.commit = m?.[3];
      e.reopened = /;\s*REOPENED\b/.test(body);
    } else {
      const m = STATE_RE.exec(body);
      e.state = m?.[1] ?? null;
      e.prep = m?.[2];
      e.commit = m?.[3];
      e.ref = m?.[4] ?? '';
      e.malformed = !m;
    }
    return e;
  });
}

/** The class a note decides: its first class word other than DUPLICATE ("DUPLICATE of X; FALSE_POSITIVE" → FALSE_POSITIVE). */
function primaryClass(note) {
  const words = note
    .split(/;\s*/)
    .map((s) => /^[A-Z_]+/.exec(s.trim())?.[0])
    .filter((w) => w && CLASSIFICATIONS.includes(w));
  return words.find((w) => w !== 'DUPLICATE') ?? words[0] ?? null;
}

/** `file`:line, `symbol` → { file, line, symbols, files } (`file` is the first file named; `files`, every one). */
export function where(cell) {
  const ticks = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const isFile = (t) => /[/.]/.test(t) && /\.[a-z]{1,5}$/.test(t) && !/\s/.test(t);
  const files = [...new Set(ticks.filter(isFile))];
  const file = files[0] ?? null;
  const line = file ? Number(new RegExp('`' + file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '`:(\\d+)').exec(cell)?.[1]) || null : null;
  const symbols = ticks.filter((t) => !files.includes(t) && /^[A-Za-z_$][\w$]*$/.test(t) && !SHA_RE.test(t));
  return { file, line, symbols, files };
}

/** Test titles quoted right after a `tests/…` path: `tests/x.test.ts` "a" and "b". Handles nested quotes. */
export function quotedTests(text) {
  const out = [];
  const re = /`(tests\/[^`\s]+)`/g;
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    const titles = [];
    for (;;) {
      const gap = /^(\s*(?:\([^)]*\)\s*)?(?:,?\s*among them|,|and|or)?\s*)"/.exec(text.slice(i));
      if (!gap || (titles.length === 0 && /^\s*(?:\([^)]*\)\s*)?(?:,(?!\s*among)|and\b|or\b)/.test(gap[1]))) break;
      const start = i + gap[1].length + 1;
      const t = title(text, start);
      if (t === null) break;
      titles.push(t);
      i = start + t.length + 1;
    }
    out.push({ file: m[1], titles, at: m.index });
  }
  // the other form the ledger uses: Test "title" in `tests/x.test.ts` (PR1-1, PR7-2, C-24 item 6); no inner quotes.
  // Only after the word "test": C-12's `the case "…" in `tests/…`` names a case inside a test, not a title.
  for (const b of text.matchAll(/\b[Tt]ests? "([^"]{3,})" in `(tests\/[^`\s]+)`/g)) {
    const q = out.find((x) => x.file === b[2] && x.at === b.index + b[0].indexOf('`'));
    if (q && !q.titles.includes(b[1])) q.titles.push(b[1]);
  }
  return out;
}

/** The title that opens at `start`: up to a `"` followed by a non-word character, with balanced inner quotes. */
function title(text, start) {
  for (let j = start; j < text.length; j++) {
    if (text[j] !== '"') continue;
    if (/\w/.test(text[j + 1] ?? '')) continue;
    const cand = text.slice(start, j);
    if ((cand.match(/"/g) ?? []).length % 2 === 0) return cand;
  }
  return null;
}

/** Every finding row with its parsed cells, history, Where, fix commits, tests, flags. */
export function rows(text) {
  const all = tables(text);
  const findings = all.filter((t) => same(t.header, FINDING_HEADER));
  const out = [];
  for (const t of findings) {
    const prM = /^Pull request (\d+)$/.exec(t.section);
    const revM = /`([0-9a-f]{7,40})`/.exec(t.heading);
    for (const r of t.rows) {
      const [id, whereCell, finding, classification = '', evidence = '', thread = '', resolved = ''] = r.cells;
      const hist = history(classification);
      // fix commits named in the text ("fixed in `sha`"), which has no position in the history, then those of ordered notes
      const namedFixes = [];
      for (const m of `${classification} ${evidence}`.matchAll(FIX_RE_G)) {
        namedFixes.push(m[1]);
        for (const x of (m[2] ?? '').matchAll(/`([0-9a-f]{7,40})`/g)) namedFixes.push(x[1]);
      }
      // commits that a Correction says fix another defect, though a note named them after "fixed in"
      const notFixes = [];
      for (const m of evidence.matchAll(NOT_FIX_RE_G)) for (const x of m[1].matchAll(/`([0-9a-f]{7,40})`/g)) notFixes.push(x[1]);
      const textFixes = namedFixes.filter((f) => !notFixes.some((n) => sameCommit(n, f)));
      const fixes = [...textFixes];
      for (const e of hist) if (e.kind === 'later' && e.prep === 'in' && ['FIXED_LATER', 'SUPERSEDED_BY_REFACTOR'].includes(e.cls)) fixes.push(e.commit);
      const groupCount = /^Not recorded: (\d+|one) /.exec(finding);
      out.push({
        id,
        line: r.line,
        pr: prM ? Number(prM[1]) : null,
        review: revM?.[1] ?? null,
        reviewHeading: t.heading,
        where: where(whereCell ?? ''),
        whereRaw: whereCell,
        finding,
        classification,
        evidence,
        thread,
        resolved,
        hist,
        fixes: [...new Set(fixes)],
        textFixes: [...new Set(textFixes)],
        notFixes: [...new Set(notFixes)],
        namedFixes: [...new Set(namedFixes)],
        tests: quotedTests(`${classification} ${evidence}`),
        // "STILL_OPEN (cleanup)", never a mention ("not a cleanup"); from pull request 18 on, `model` takes it from the Severity line
        cleanup: /\(cleanup\b/i.test(classification) || /^cleanup\b/i.test(finding) || /\bA cleanup\b|\bcleanup done in\b|\(cleanup\)/.test(evidence),
        groupSize: groupCount ? (groupCount[1] === 'one' ? 1 : Number(groupCount[1])) : 1,
        probe: /\bprobe\b/i.test(evidence),
        typecheck: /\btypecheck\b|tsc --noEmit|\bthe typecheck\b/i.test(evidence),
        corrections: (evidence.match(/Correction:/g) ?? []).length,
        proseSeverity: /\((P[0-3])\b/.exec(classification)?.[1] ?? null,
      });
    }
  }
  return out;
}

export function openTable(text) {
  return tables(text)
    .filter((t) => t.section === 'Open' && t.header[0] === 'ID')
    .flatMap((t) => t.rows.map((r) => ({ id: r.cells[0], line: r.line, cells: r.cells })));
}

export function recurringTable(text) {
  return tables(text)
    .filter((t) => t.section === 'Recurring claims')
    .flatMap((t) => {
      const col = t.header.findIndex((h) => h.startsWith('Raised as'));
      const rcol = t.header.indexOf('Relation');
      return t.rows.map((r) => ({
        relation: rcol >= 0 ? r.cells[rcol] : /none is a DUPLICATE/.test(r.cells[3] ?? '') ? 'separate defects' : 'same claim',
        relationWritten: rcol >= 0,
        line: r.line,
        claim: r.cells[0],
        where: r.cells[1],
        ids: splitIds((r.cells[col] ?? '').replace(/\([^)]*\)/g, '')),
        classification: r.cells[3],
      }));
    });
}

// ---------------------------------------------------------------- verification and lifecycle

/**
 * How a row's evidence can be checked. `sources(file)` returns the text of a tracked test file (or null).
 *  test          a quoted title exists in its tracked file at HEAD (automated, re-run by CI)
 *  test-missing  titles are quoted but none exists at HEAD any more (renamed or removed: protection lost)
 *  test-file     a test file is named with no title
 *  typecheck     only the typecheck is cited
 *  probe         a probe (manual; uncommitted ones cannot be re-run)
 *  none
 */
export function verification(row, sources) {
  const found = [];
  const missing = [];
  for (const q of row.tests)
    for (const t of q.titles) {
      const src = sources(q.file);
      (src !== null && titleIn(src, t) ? found : missing).push({ file: q.file, title: t });
    }
  const kind = found.length ? 'test' : missing.length ? 'test-missing' : row.tests.length ? 'test-file' : row.typecheck ? 'typecheck' : row.probe ? 'probe' : 'none';
  return { kind, found, missing };
}

/**
 * A quoted test title as a regular expression source. The printf placeholders of `it.each` titles (%s, %d, %i, %j, %o,
 * %#, $name) match the text each case puts there: `placeholder` (in source code, any text up to a quote; in a test
 * name vitest reports, any text). In source code a quote may be escaped.
 */
export function titlePattern(t, { source = true } = {}) {
  return t
    .split(/(%[sdijfo#%]|\$[A-Za-z_]\w*)/)
    .map((part, i) => {
      if (i % 2) return source ? '[^\'"`\\n]*?' : '.*?';
      const esc = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return source ? esc.replace(/'/g, "\\\\?'").replace(/"/g, '\\\\?"') : esc;
    })
    .join('');
}

/** A test call up to its title's opening quote: it, test, describe, bench or suite, with `.only`, `.each(cases)` and the like. */
const TEST_CALL = /\b(?:it|test|describe|bench|suite)(?:\.\w+|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\(\s*(['"`])/g;
/** The shortest quoted start of a title that may stand for the whole title. */
export const MIN_TITLE_PREFIX = 20;

/** The titles of the test calls of a test file (string literals right after `it(`, `test.each(…)(`, `describe(`, …), unescaped. */
const titlesCache = new Map();
export function testTitles(src) {
  src = String(src);
  if (titlesCache.has(src)) return titlesCache.get(src);
  const out = [];
  if (titlesCache.size > 256) titlesCache.clear();
  titlesCache.set(src, out);
  for (const m of src.matchAll(TEST_CALL)) {
    const q = m[1];
    let s = '';
    for (let i = m.index + m[0].length; i < src.length; i++) {
      if (src[i] === '\\') s += src[++i] ?? '';
      else if (src[i] === q) {
        out.push(s);
        break;
      } else s += src[i];
    }
  }
  return out;
}

/**
 * Whether `t` is the title of a test call of the test file, or, when it is at least MIN_TITLE_PREFIX characters long,
 * the start of exactly one (the ledger often quotes a title without its last words). Never another string of the file
 * (an expected value, a message), a comment, a short prefix or one that several tests share.
 */
export function titleIn(src, t) {
  const titles = testTitles(src);
  const p = titlePattern(t, { source: false });
  if (titles.some((x) => new RegExp(`^${p}$`).test(x))) return true;
  return t.length >= MIN_TITLE_PREFIX && titles.filter((x) => new RegExp(`^${p}`).test(x)).length === 1;
}

/** Whether the name of a test that ran (`it.each` placeholders filled in) is the quoted title `t`, or starts with it. */
export function titleMatches(name, t) {
  return new RegExp(`^${titlePattern(t, { source: false })}`).test(name);
}

/** The rows rule A may make VERIFIED: `opts.ruleA` as given (`'any'`: no freeze), or else the frozen baseline set. */
function ruleAScope(ruleA) {
  if (ruleA === 'any') return null;
  return ruleA === undefined ? RULE_A_BASELINE_SET : new Set(ruleA);
}
const RULE_A_BASELINE_SET = new Set(RULE_A_BASELINE);

/**
 * Lifecycle state of one row, from its own text only (and the test sources for VERIFIED). Walk the history in order:
 *  - the initial class and each `Later:` class map to a state (§3.2 of the design: "not recorded" and NEEDS_REPRODUCTION
 *    DETECTED, STILL_OPEN TRIAGED, FIXED_LATER and SUPERSEDED_BY_REFACTOR FIXED, FALSE_POSITIVE and STALE_REVIEW_OR_INDEX
 *    FALSE_POSITIVE; a row with no class it knows is DETECTED, undecided);
 *  - a `Later: STILL_OPEN` after an ordered fix note or a VERIFIED note, or one marked `; REOPENED`, reopens the row, and
 *    so does a `RECURRING of X` link on a row that holds. While a row is REOPENED or IN_PROGRESS ("held"), a later
 *    STILL_OPEN or NEEDS_REPRODUCTION keeps it so, and only an ordered `Later: FIXED_LATER in <fix>` closes it (fix
 *    text elsewhere in the row no longer counts); a FALSE_POSITIVE ends it;
 *  - a `State:` note applies only when the state reached allows it (rule 8), and the result says which notes applied.
 * Then the ledger's fix convention (a STILL_OPEN that names "fixed in `sha`" is FIXED) and rule A: a FIXED row of the
 * frozen baseline set (`opts.ruleA`), not a cleanup, not superseded, never reopened, whose quoted test exists at HEAD.
 */
export function rowState(row, sources, opts = {}) {
  let s = null;
  let held = null; // REOPENED or IN_PROGRESS while only an ordered fix note closes the row
  let fixedByNote = false;
  let recurringNew = false; // a new row RECURRING of X: its own "fixed in" closes it, as for any STILL_OPEN row
  let reopenedEver = false;
  const why = [];
  const notes = [];
  const ver = verification(row, sources);
  const fixedByConvention = () => (s === 'TRIAGED' || (s === 'REOPENED' && recurringNew)) && row.fixes.length > 0 && !held;
  const reopen = (because) => {
    s = 'REOPENED';
    held = 'REOPENED';
    fixedByNote = false;
    recurringNew = false;
    reopenedEver = true;
    why.push(because);
  };
  row.hist.forEach((e, index) => {
    if (e.kind === 'initial' || e.kind === 'later') {
      const c = e.cls;
      if (e.kind === 'later' && c === 'STILL_OPEN' && (e.reopened || (s === 'FIXED' && fixedByNote) || s === 'VERIFIED')) return reopen(`reopened ${e.prep} ${e.commit}`);
      if (held) {
        if ((c === 'FIXED_LATER' || c === 'SUPERSEDED_BY_REFACTOR') && e.kind === 'later' && e.prep === 'in') {
          s = 'FIXED';
          held = null;
          fixedByNote = true;
        } else if (c === 'FALSE_POSITIVE' || c === 'STALE_REVIEW_OR_INDEX') {
          s = 'FALSE_POSITIVE';
          held = null;
        } else if (e.rel.RECURRING.length) reopenedEver = true;
        // a STILL_OPEN or NEEDS_REPRODUCTION re-check, or a fix that is not an ordered "in" note: still held
        return;
      }
      if (c === 'NOT_RECORDED' || c === 'NEEDS_REPRODUCTION') s = 'DETECTED';
      else if (c === 'FALSE_POSITIVE' || c === 'STALE_REVIEW_OR_INDEX') s = 'FALSE_POSITIVE';
      else if (c === 'STILL_OPEN') s = 'TRIAGED';
      else if (c === 'FIXED_LATER' || c === 'SUPERSEDED_BY_REFACTOR') {
        s = 'FIXED';
        if (e.kind === 'later' && e.prep === 'in') fixedByNote = true;
      } else if (c === 'DUPLICATE') {
        // "DUPLICATE of X" with no class of its own says nothing about the reviewed commit: undecided (never X's state,
        // which would make a repeat VERIFIED with no evidence and hide a recurrence). 0 rows in history; check rejects it.
        s = 'DETECTED';
        why.push(`DUPLICATE of ${e.rel.DUPLICATE[0]} with no class of its own`);
      } else if (s === null) {
        s = 'DETECTED';
        why.push('no classification this ledger knows');
      }
      if (e.rel.RECURRING.length && s === 'TRIAGED') {
        reopen(`recurring of ${e.rel.RECURRING.join(', ')}`);
        // a new row of that form closes by its own "fixed in", like any STILL_OPEN row; a later note keeps it held
        if (e.kind === 'initial') {
          recurringNew = true;
          held = null;
        }
      }
    } else if (e.kind === 'state' && EXPLICIT_STATES.includes(e.state)) {
      const from = fixedByConvention() ? 'FIXED' : s;
      let applied = false;
      if (e.state === 'IN_PROGRESS' && ['TRIAGED', 'REOPENED'].includes(s)) {
        s = 'IN_PROGRESS';
        held = 'IN_PROGRESS';
        recurringNew = false;
        applied = true;
      } else if (e.state === 'ACCEPTED_RISK' && ['TRIAGED', 'REOPENED', 'IN_PROGRESS'].includes(s) && !fixedByConvention()) {
        s = 'ACCEPTED_RISK';
        held = null;
        applied = true;
      } else if (e.state === 'VERIFIED' && row.fixes.length > 0 && (s === 'FIXED' || s === 'VERIFIED' || fixedByConvention())) {
        // a VERIFIED note may follow the fix convention (STILL_OPEN with "fixed in `sha`"), whose text has no position
        s = 'VERIFIED';
        recurringNew = false;
        applied = true;
      }
      notes.push({ index, state: e.state, applied, from });
    }
  });
  // the ledger's fix convention: a STILL_OPEN / FIXED_LATER row that names a fix commit is closed
  if (fixedByConvention()) {
    s = 'FIXED';
    why.push('STILL_OPEN with a fix');
  }
  if (s === 'FIXED' && !row.fixes.length) {
    s = 'TRIAGED';
    why.push('FIXED_LATER names no fix commit');
  }
  let ruleA = false;
  const scope = ruleAScope(opts.ruleA);
  if (
    s === 'FIXED' &&
    ver.kind === 'test' &&
    !row.cleanup &&
    (row.pr ?? 0) < FORWARD_FROM_PR &&
    !reopenedEver &&
    effectiveClass(row) !== 'SUPERSEDED_BY_REFACTOR' &&
    (scope === null || scope.has(row.id))
  ) {
    s = 'VERIFIED';
    ruleA = true;
    why.push('named regression test exists at HEAD');
  }
  return { state: s, why, verification: ver, ruleA, reopenedEver, stateNotes: notes };
}

/**
 * Rule A is frozen at the baseline (the commit that adds the Metrics block): rows that rule A makes VERIFIED at HEAD
 * but did not at the baseline. A title added later to an old row (a Correction, an Evidence note) must not turn a
 * FIXED row into VERIFIED without a rule-B note; a renamed title of a row that rule A already covered at the baseline
 * is fine. `base` is the model of the baseline ledger with the baseline's test files (git show), `head` that of HEAD.
 */
export function ruleAGrowth(base, head) {
  const before = new Set(base.rows.filter((r) => r.ruleA).map((r) => r.id));
  return head.rows.filter((r) => r.ruleA && !before.has(r.id)).map((r) => r.id);
}

// ---------------------------------------------------------------- claims and relations

/**
 * The ledger as data: its rows with their states, its reviews, the Open and Recurring claims tables, and its claims
 * (`defects`: union-find over DUPLICATE, RECURRING and the legacy links, then the "same claim" rows of Recurring claims;
 * the root of a claim is its oldest row). `sources(file)` gives the text of a tracked test file, or null. `opts.ruleA`:
 * the rows rule A may make VERIFIED (default the frozen RULE_A_BASELINE; `'any'` derives it with no freeze, as the
 * baseline itself was derived).
 */
export function model(text, sources, opts = {}) {
  const rs = rows(text);
  const byId = new Map(rs.map((r) => [r.id, r]));
  const revs = reviews(text);
  const open = openTable(text);
  const rec = recurringTable(text);
  // from pull request 18 on, a row is a cleanup when its review's Severity line says so (not by a word in its text)
  for (const r of rs) {
    if ((r.pr ?? 0) < FORWARD_FROM_PR) continue;
    const sev = revs.find((v) => v.pr === r.pr && v.sha === r.review)?.severity?.map.get(r.id);
    if (sev !== undefined) r.cleanup = sev === 'cleanup';
  }
  // each row's state comes from its own text (a DUPLICATE never inherits its target's state)
  for (const r of rs) Object.assign(r, rowState(r, sources, opts));
  // canonical defects: union over DUPLICATE, RECURRING and the legacy links; never SIMILAR, never the Recurring table
  const parent = new Map(rs.map((r) => [r.id, r.id]));
  const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  const order = new Map(rs.map((r) => [r.id, orderKey(r)]));
  const union = (a, b) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb) return;
    // the root is the earliest row (oldest PR, oldest review, first row)
    if (order.get(ra) <= order.get(rb)) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  for (const r of rs) for (const e of r.hist) for (const t of [...e.rel.DUPLICATE, ...e.rel.RECURRING, ...e.rel.legacy]) union(r.id, t);
  const linkRoot = new Map(rs.map((r) => [r.id, find(r.id)]));
  const linkOnly = new Set(linkRoot.values()).size;
  for (const g of rec) if (g.relation === 'same claim') for (const id of g.ids.slice(1)) union(g.ids[0], id);
  const defects = new Map();
  for (const r of rs) {
    const k = find(r.id);
    if (!defects.has(k)) defects.set(k, []);
    defects.get(k).push(r);
  }
  const defectList = [...defects.entries()].map(([root, members]) => ({ root, members, state: defectState(members), size: members.reduce((n, m) => n + m.groupSize, 0) }));
  for (const d of defectList) for (const m of d.members) m.defect = d.root;
  // relations of every linked row, as the owner's four kinds
  for (const r of rs) r.relationKinds = relationKinds(r, byId);
  return { rows: rs, byId, reviews: revs, prSections: prSections(text), open, recurring: rec, defects: defectList, linkOnlyDefects: linkOnly, linkRoot };
}

/** Every `## Pull request N` section with the number of `### Review` subsections it has (0: no review is recorded). */
export function prSections(text) {
  const out = [];
  for (const ln of text.split('\n')) {
    const h2 = /^## Pull request (\d+)\s*$/.exec(ln);
    if (h2) out.push({ pr: Number(h2[1]), reviews: 0 });
    else if (/^## /.test(ln)) out.push({ pr: null, reviews: 0 });
    else if (/^### Review(?: \d+)? of `[0-9a-f]{7,40}`/.test(ln) && out.length) out[out.length - 1].reviews++;
  }
  return out.filter((s) => s.pr !== null);
}

/** Oldest first: PR number, then review number (from the heading), then the row's place in its review's table (Graphify's order, top first). */
export function orderKey(r) {
  const n = Number(/Review (\d+)/.exec(r.reviewHeading)?.[1] ?? 1);
  return (r.pr ?? 0) * 1e9 + n * 1e6 + r.line;
}

/** Whether a row records a recurrence: a RECURRING link, a REOPENED note, or a reopen its history derives. */
export const recordsRecurrence = (r) => Boolean(r.reopenedEver) || (r.hist ?? []).some((e) => e.rel?.RECURRING?.length || e.reopened);

/**
 * The state of a defect: open if any member is open; else accepted; else FIXED when a member that records a
 * recurrence is only FIXED (the proof of an older fix says nothing of the new one); else real (VERIFIED if any member
 * is); else false positive.
 */
export function defectState(members) {
  const st = members.map((m) => m.state);
  for (const s of ['REOPENED', 'IN_PROGRESS', 'TRIAGED', 'DETECTED']) if (st.includes(s)) return s;
  if (st.includes('ACCEPTED_RISK')) return 'ACCEPTED_RISK';
  if (members.some((m) => m.state === 'FIXED' && recordsRecurrence(m))) return 'FIXED';
  if (st.includes('VERIFIED')) return 'VERIFIED';
  if (st.includes('FIXED')) return 'FIXED';
  return 'FALSE_POSITIVE';
}

/**
 * The owner's four relations, derived from the link and the row's own class:
 *  RECURRING                 `RECURRING of X`: fixed, and back at the reviewed SHA
 *  UNRESOLVED_REPEAT         `DUPLICATE of X` on a row that held (STILL_OPEN / FIXED_LATER): same defect, not yet fixed then
 *  STALE_OR_DUPLICATE_REPORT `DUPLICATE of X` on a FALSE_POSITIVE row: a repeated false claim, or a defect already fixed
 *                            at the reviewed SHA raised again; also STALE_REVIEW_OR_INDEX
 *  SIMILAR_DIFFERENT_CAUSE   `SIMILAR to X`: a look-alike, its own defect
 */
export function relationKinds(r, byId) {
  const out = [];
  for (const e of r.hist) {
    for (const t of e.rel.RECURRING) out.push({ kind: 'RECURRING', target: t });
    for (const t of e.rel.SIMILAR) out.push({ kind: 'SIMILAR_DIFFERENT_CAUSE', target: t });
    for (const t of [...e.rel.DUPLICATE, ...e.rel.legacy]) {
      const cls = e.cls ?? r.hist[0].cls;
      const target = byId.get(t);
      const kind =
        cls === 'FALSE_POSITIVE' || cls === 'STALE_REVIEW_OR_INDEX'
          ? target && ['FIXED', 'VERIFIED'].includes(target.state)
            ? 'STALE_OR_DUPLICATE_REPORT (fixed defect re-raised)'
            : 'STALE_OR_DUPLICATE_REPORT (repeated false claim)'
          : 'UNRESOLVED_REPEAT';
      out.push({ kind, target: t, legacy: e.rel.legacy.includes(t) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- problems: lifecycle, relations, coverage, recurrence

/** The repository whose comments may record an owner decision (ACCEPTED_RISK); matched without regard to case. */
export const REPOSITORY = 'franekhenclewski-eng/future-archive-engine';

/**
 * The rules on states, relations, the Open table, Coverage and Severity lines, Recurring claims and the forward-only
 * recurrence guard, as "line N: …" or "review <sha> (line N): …". `ctx` (every member optional):
 *   sources(file)    the text of a tracked test file, or null (titles in State notes are looked up there)
 *   tracked          the tracked files (a decision record of an ACCEPTED_RISK note must be one)
 *   isCommit(sha)    git: the SHA names a commit of this history
 *   isAncestor(a, b) git: commit a is an ancestor of commit b (or the same commit)
 *   head             git: the HEAD commit (every fix commit must be its ancestor)
 *   requireCoverage, requireRelation, reconcile, strictCounts: see LEDGER_REQUIREMENTS; strictCounts (findings =
 *                    rows + group extras + re-raised, per review) always applies from pull request FORWARD_FROM_PR on.
 * The rules that need git are skipped when its functions are missing (a shallow clone): callers must say so.
 */
export function lifecycleProblems(m, ctx = {}) {
  const bad = [];
  const ids = m.byId;
  const repoRe = new RegExp(
    `(?:^|[\\s(<])https://github\\.com/${REPOSITORY.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}/(?:pull|issues)/\\d+#(?:issuecomment-|discussion_r|pullrequestreview-)\\d+(?![\\w/-])`,
    'i',
  );
  for (const r of m.rows) {
    const at = `line ${r.line}: ${r.id}`;
    let prior = null;
    const fixesSoFar = new Set(r.textFixes ?? r.fixes);
    // a row that is the same defect as X in one note and a look-alike of X in another
    const sameAs = new Set(r.hist.flatMap((e) => [...e.rel.DUPLICATE, ...e.rel.RECURRING, ...e.rel.legacy]));
    for (const t of new Set(r.hist.flatMap((e) => e.rel.SIMILAR))) if (sameAs.has(t)) bad.push(`${at}: ${t} cannot be both the same defect and a similar one`);
    r.hist.forEach((e, index) => {
      if (ctx.isCommit && e.kind !== 'initial' && e.commit && !ctx.isCommit(e.commit))
        bad.push(`${at}: the ${e.kind === 'state' ? 'State' : 'Later'} note's commit ${e.commit} is not a commit of this history`);
      if (e.kind === 'state') {
        const applied = (r.stateNotes ?? []).find((n) => n.index === index);
        if (e.malformed) bad.push(`${at}: the state note "${e.text}" does not read "<STATE> in|at \`<commit>\` (<reference>)"`);
        else if (!EXPLICIT_STATES.includes(e.state)) bad.push(`${at}: ${e.state} is derived, never written (write only ${EXPLICIT_STATES.join(', ')})`);
        else if (applied && !applied.applied) bad.push(`${at}: State: ${e.state} does not apply to a finding that is ${applied.from ?? 'unclassified'} there (rule 8), so it changes nothing`);
        if (e.malformed || !EXPLICIT_STATES.includes(e.state)) {
          // reported above
        } else if (e.state === 'ACCEPTED_RISK') {
          const doc = /`(docs\/[^`]+\.md)`/.exec(e.ref)?.[1];
          if (!repoRe.test(e.ref) && !(doc && (!ctx.tracked || ctx.tracked.has(doc))))
            bad.push(`${at}: ACCEPTED_RISK names no owner decision (a link to the decision comment on ${REPOSITORY}, or a tracked decision record under docs/)`);
        } else if (e.state === 'IN_PROGRESS' && !/pull request \d+|`[0-9a-f]{7,40}`|branch `[^`]+`/.test(e.ref)) bad.push(`${at}: IN_PROGRESS names no pull request, branch or commit`);
        else if (e.state === 'VERIFIED') {
          const q = quotedTests(e.ref);
          const review = /review `([0-9a-f]{7,40})`/.exec(e.ref)?.[1];
          const fails = /fails at `([0-9a-f]{7,40})`/.exec(e.ref)?.[1];
          const okTest = q.some((x) => x.titles.some((t) => ctx.sources && ctx.sources(x.file) !== null && titleIn(ctx.sources(x.file), t)));
          // a recorded, complete review of the SAME pull request, later than the row's review, at a commit that has the fix,
          // which did not raise the claim again (a review of another pull request never read the row's file)
          const rv = review ? m.reviews.find((v) => v.sha === review && v.pr === r.pr && v.n > (m.reviews.find((w) => w.pr === r.pr && w.sha === r.review)?.n ?? Infinity)) : null;
          const reRaisedThere =
            rv && (rv.coverage?.reRaised.includes(r.id) || m.rows.some((x) => x.review === review && x.pr === rv.pr && x.hist.some((h) => [...h.rel.DUPLICATE, ...h.rel.RECURRING].includes(r.id))));
          const fixThere = rv && (!ctx.isAncestor || (r.fixes.length > 0 && r.fixes.every((f) => ctx.isAncestor(f, review))));
          const okReview = Boolean(rv && rv.coverage?.complete === 'yes' && fixThere && !reRaisedThere);
          if (review && !okReview && !okTest)
            bad.push(
              `${at}: review \`${review}\` does not verify the fix: it must be a later review of pull request ${r.pr} recorded here, complete, at a commit with the fix, and must not raise the claim again`,
            );
          if (!okTest && !okReview) bad.push(`${at}: VERIFIED needs a regression test that exists ("tests/…" "title") or a recorded complete review; a probe or a claim is not enough`);
          if (okTest && !fails) bad.push(`${at}: VERIFIED by a test names no pre-fix commit it fails at ("fails at \`<sha>\`")`);
          if (fails && ctx.isCommit && !ctx.isCommit(fails)) bad.push(`${at}: "fails at \`${fails}\`" is not a commit of this history`);
          else if (fails && ctx.isAncestor && r.fixes.some((f) => ctx.isAncestor(f, fails))) bad.push(`${at}: "fails at \`${fails}\`" already contains the fix`);
        }
      }
      // a DUPLICATE must say what holds at its own reviewed commit; otherwise a recurrence could hide behind it
      if (e.kind !== 'state' && e.cls === 'DUPLICATE')
        bad.push(
          `${at}: DUPLICATE of ${e.rel.DUPLICATE.join(', ')} needs its own class at the commit it was checked at (STILL_OPEN, FIXED_LATER, FALSE_POSITIVE, STALE_REVIEW_OR_INDEX or NEEDS_REPRODUCTION)`,
        );
      // a row that holds at a commit which already has every fix the row names: a recurrence, or a wrong fix
      if (ctx.isAncestor && r.fixes.length && !(e.kind === 'later' && e.reopened)) {
        const heldAt = e.kind === 'initial' && e.cls === 'STILL_OPEN' ? r.review : e.kind === 'later' && e.cls === 'STILL_OPEN' ? e.commit : null;
        if (heldAt && r.fixes.every((f) => ctx.isAncestor(f, heldAt)))
          bad.push(
            `${at}: holds at ${heldAt}, which already contains its fix ${r.fixes.join(', ')}: mark the note "; REOPENED" (and close it with a later "Later: FIXED_LATER in"), or correct the fix commit`,
          );
      }
      // a REOPENED note needs a fix recorded before it (in the row's text, or in an earlier ordered note)
      if (e.kind === 'later' && e.reopened && !fixesSoFar.size && prior !== 'FIXED') bad.push(`${at}: REOPENED, but the row records no earlier fix`);
      // the commit a note was checked at: a later STILL_OPEN note holds at its own commit, any other note at the reviewed one
      const checkedAt = e.kind === 'later' && e.cls === 'STILL_OPEN' && e.commit ? e.commit : r.review;
      for (const t of e.rel.RECURRING) {
        const tr = ids.get(t);
        if (!tr) bad.push(`${at}: RECURRING of ${t}, which no row has`);
        else if (t === r.id) bad.push(`${at}: RECURRING of itself`);
        else if (!['FIXED', 'VERIFIED'].includes(tr.state)) bad.push(`${at}: RECURRING of ${t}, which was never fixed (${tr.state}): a repeat of an unfixed defect is DUPLICATE of ${t}`);
        else if (ctx.isAncestor && checkedAt && !tr.fixes.some((f) => ctx.isAncestor(f, checkedAt)))
          bad.push(`${at}: RECURRING of ${t}, but its fix is not in the commit it was checked at, ${checkedAt}: an unresolved repeat is DUPLICATE of ${t}`);
      }
      for (const t of e.rel.SIMILAR) {
        if (!ids.get(t)) bad.push(`${at}: SIMILAR to ${t}, which no row has`);
        else if (t === r.id) bad.push(`${at}: SIMILAR to itself`);
      }
      if (ctx.isAncestor && checkedAt && e.rel.DUPLICATE.length && ['STILL_OPEN', 'FIXED_LATER'].includes(e.cls ?? r.hist[0].cls))
        for (const t of e.rel.DUPLICATE) {
          const tr = ids.get(t);
          if (tr && ['FIXED', 'VERIFIED'].includes(tr.state) && tr.fixes.length && tr.fixes.every((f) => ctx.isAncestor(f, checkedAt)))
            bad.push(`${at}: holds at ${checkedAt}, which already contains the fix of ${t}: that is RECURRING of ${t}, not a DUPLICATE`);
        }
      if (e.kind === 'later' && e.prep === 'in' && ['FIXED_LATER', 'SUPERSEDED_BY_REFACTOR'].includes(e.cls)) fixesSoFar.add(e.commit);
      prior = e.kind === 'later' && e.cls === 'FIXED_LATER' ? 'FIXED' : prior;
    });
    for (const n of r.notFixes ?? [])
      if (!(r.namedFixes ?? []).some((f) => sameCommit(n, f))) bad.push(`${at}: "Correction: not a fix of this finding" names ${n}, which the row never names as a fix ("fixed in")`);
    if (ctx.isCommit) for (const f of r.fixes) if (!ctx.isCommit(f)) bad.push(`${at}: fix commit ${f} is not in this history`);
    if (ctx.isAncestor && ctx.head) for (const f of r.fixes) if (ctx.isCommit?.(f) && !ctx.isAncestor(f, ctx.head)) bad.push(`${at}: fix commit ${f} is not an ancestor of HEAD`);
  }
  // Open = open states, plus unresolved threads
  const listed = new Set(m.open.map((o) => o.id));
  for (const r of m.rows) {
    const shouldList = OPEN_STATES.includes(r.state) || r.resolved === 'no';
    if (shouldList && !listed.has(r.id)) bad.push(`line ${r.line}: ${r.id} is ${r.state}${r.resolved === 'no' ? ' with an unresolved thread' : ''}, but not listed under Open`);
    if (!shouldList && listed.has(r.id)) bad.push(`line ${m.open.find((o) => o.id === r.id).line}: Open lists ${r.id}, which is ${r.state}`);
  }
  // reviews: coverage and severity lines (required for every review once the migration has written them)
  for (const rv of m.reviews) {
    const tag = `review ${rv.sha} (line ${rv.line})`;
    if (!rv.coverage) {
      if (ctx.requireCoverage) bad.push(`${tag}: no Coverage line`);
    } else {
      for (const p of rv.coverage.problems) bad.push(`${tag}: Coverage: ${p}`);
      for (const id of rv.coverage.reRaised) {
        const r = ids.get(id);
        if (!r) bad.push(`${tag}: re-raised ${id}, which no row has`);
        else if (r.pr !== rv.pr) bad.push(`${tag}: re-raised ${id} of pull request ${r.pr}: a repeat in another pull request gets its own row`);
        // raised again at a commit that already has its fix: a stale report or a recurrence, never silence
        else if (
          ctx.isAncestor &&
          r.fixes.length &&
          r.fixes.every((f) => ctx.isAncestor(f, rv.sha)) &&
          // classified at that commit as a stale report, or as a recurrence: an undecided note (NEEDS_REPRODUCTION) is not enough
          !r.hist.some(
            (h) =>
              h.kind === 'later' &&
              h.commit &&
              (h.commit.startsWith(rv.sha) || rv.sha.startsWith(h.commit)) &&
              (['FALSE_POSITIVE', 'STALE_REVIEW_OR_INDEX'].includes(h.cls) || (h.cls === 'STILL_OPEN' && h.reopened)),
          )
        )
          bad.push(
            `${tag}: re-raised ${id}, whose fix is already in ${rv.sha}: classify the repeat in ${id}'s row ("Later: FALSE_POSITIVE at \`${rv.sha}\`" for a stale report, "Later: STILL_OPEN at \`${rv.sha}\`; REOPENED" for a recurrence)`,
          );
      }
      const tableIds = m.rows.filter((r) => r.pr === rv.pr && r.review === rv.sha);
      const extra = tableIds.reduce((n, r) => n + r.groupSize - 1, 0);
      if (
        rv.coverage.findings !== null &&
        !Number.isNaN(rv.coverage.findings) &&
        (ctx.strictCounts || rv.pr >= FORWARD_FROM_PR) &&
        rv.coverage.findings !== tableIds.length + extra + rv.coverage.reRaised.length
      )
        bad.push(`${tag}: findings ${rv.coverage.findings} is not rows ${tableIds.length} + group extras ${extra} + re-raised ${rv.coverage.reRaised.length}`);
    }
    // required from pull request 18 on, for a review with rows of its own: one with none (no finding, or only repeats) has nothing to grade
    if (rv.severity) {
      for (const p of rv.severity.problems) bad.push(`${tag}: Severity: ${p}`);
      const tableIds = new Set(m.rows.filter((r) => r.pr === rv.pr && r.review === rv.sha).map((r) => r.id));
      for (const id of rv.severity.map.keys()) if (!tableIds.has(id)) bad.push(`${tag}: Severity names ${id}, which is not a row of this review`);
      for (const id of tableIds) if (!rv.severity.map.has(id)) bad.push(`${tag}: Severity has no entry for ${id}`);
      for (const [id, sev] of rv.severity.map) {
        const r = ids.get(id);
        if (!r || r.pr !== rv.pr || r.review !== rv.sha) continue;
        // the Severity line and the row's own words must agree (a priority quoted in the classification, a cleanup)
        if (/^P[0-3]$/.test(sev) && r.proseSeverity && r.proseSeverity !== sev) bad.push(`${tag}: Severity gives ${id} ${sev}, but its classification says (${r.proseSeverity}`);
        if (rv.pr >= FORWARD_FROM_PR && /\(cleanup\b/i.test(r.classification) !== (sev === 'cleanup'))
          bad.push(`${tag}: Severity gives ${id} ${sev}, but its classification ${sev === 'cleanup' ? 'is not' : 'is'} "(cleanup)"`);
      }
    } else if (ctx.requireCoverage && rv.pr >= FORWARD_FROM_PR && m.rows.some((r) => r.pr === rv.pr && r.review === rv.sha)) bad.push(`${tag}: no Severity line`);
  }
  // Recurring claims: relation values; a row sits in one claim row; no same-defect link inside a separate-defects row
  const seen = new Map();
  for (const g of m.recurring) {
    if (!['same claim', 'separate defects'].includes(g.relation)) bad.push(`line ${g.line}: Relation is "${g.relation}", not "same claim" or "separate defects"`);
    if (ctx.requireRelation && !g.relationWritten) bad.push(`line ${g.line}: no Relation column`);
    for (const id of g.ids) {
      if (seen.has(id)) bad.push(`line ${g.line}: ${id} is also raised in the claim on line ${seen.get(id)}`);
      else seen.set(id, g.line);
    }
    // "separate defects" adds no merge: linked subgroups stay merged by their links (line 87 holds three of them). It is
    // wrong only when the links alone already make every ID of the row one claim.
    if (g.relation === 'separate defects' && g.ids.length > 1 && new Set(g.ids.map((id) => m.linkRoot.get(id))).size === 1)
      bad.push(`line ${g.line}: the links already make ${g.ids.join(', ')} one claim, so the row is "same claim", not "separate defects"`);
  }
  // global count: what Graphify counted = findings in rows + repeats recorded without a row, over the reviews that state
  // their count (a review whose count is unknown is left out with its rows, and the message says so; never silence)
  if (ctx.reconcile) {
    const knownCount = (v) => typeof v.coverage?.findings === 'number' && !Number.isNaN(v.coverage.findings);
    const known = m.reviews.filter(knownCount);
    const ofKnown = (r) => known.some((v) => v.pr === r.pr && v.sha === r.review);
    const reported = known.reduce((n, v) => n + v.coverage.findings, 0);
    const inRows = m.rows.filter(ofKnown).reduce((n, r) => n + r.groupSize, 0);
    const repeats = known.reduce((n, v) => n + v.coverage.reRaised.length, 0);
    const left = m.reviews.length - known.length;
    if (known.length && reported !== inRows + repeats)
      bad.push(
        `counts: Graphify counted ${reported} findings, the rows hold ${inRows} and the reviews name ${repeats} repeats${left ? ` (over the ${known.length} reviews that state a count; ${left} do not)` : ''}`,
      );
    const orphans = m.rows.filter((r) => !m.reviews.some((v) => v.pr === r.pr && v.sha === r.review));
    for (const r of orphans) bad.push(`line ${r.line}: ${r.id} is under no recorded review, so its findings cannot be reconciled`);
  }
  // forward-only: recurrence guard and ID scheme for new pull requests
  for (const r of m.rows) {
    if (r.pr === null || r.pr < FORWARD_FROM_PR) continue;
    if (!new RegExp(`^P${r.pr}-\\d+$`).test(r.id)) bad.push(`line ${r.line}: ${r.id}: a finding of pull request ${r.pr} is numbered P${r.pr}-<n>`);
    for (const c of candidates(m, r)) {
      if (c.score < 2) continue;
      const linked = r.defect === c.row.defect || r.hist.some((e) => e.rel.SIMILAR.includes(c.row.id));
      if (!linked) bad.push(`line ${r.line}: ${r.id} matches ${c.row.id} (${c.why}; ${c.row.state}): link it (DUPLICATE of, RECURRING of or SIMILAR to ${c.row.id})`);
    }
  }
  return bad;
}

// ---------------------------------------------------------------- matching (historical regression detection)

const STOP = new Set(
  'the a an of to and or in on at is are be by for with when its it as that this from not no so than then into can only one two its their which while after before over under each every'.split(' '),
);
const words = (s) =>
  new Set(
    (s ?? '')
      .toLowerCase()
      .replace(/`[^`]*`/g, ' ')
      .match(/[a-z][a-z0-9-]{3,}/g)
      ?.filter((w) => !STOP.has(w)) ?? [],
  );
const jaccard = (a, b) => {
  const i = [...a].filter((x) => b.has(x)).length;
  return i / (a.size + b.size - i || 1);
};

/**
 * Earlier rows that may be the same claim as `q`, a row of the ledger or a query ({ where: { file, symbols }, finding,
 * pr }): one point each for the same file, the same symbol in that file, and claim words with a Jaccard index of at
 * least 0.25. Rows with 2 points or more, highest score first, then newest first. "Earlier" is an earlier pull request,
 * or for a row of the ledger an earlier review or table position of its own; a query with no `pr` is compared with
 * every row.
 */
export function candidates(m, q) {
  const qw = words(q.finding);
  const symbols = q.where.symbols ?? [];
  // every file a row names counts, not only the first (a finding often names the caller and the callee)
  const filesOf = (w) => w.files ?? (w.file ? [w.file] : []);
  const qFiles = filesOf(q.where);
  const out = [];
  for (const r of m.rows) {
    if (r.id === q.id) continue;
    if (q.pr !== undefined && q.pr !== null && r.pr !== null && (r.pr > q.pr || (r.pr === q.pr && q.line !== undefined && orderKey(r) >= orderKey(q)))) continue;
    let score = 0;
    const why = [];
    if (filesOf(r.where).some((f) => qFiles.includes(f))) {
      score += 1;
      why.push('same file');
      if (symbols.some((s) => r.where.symbols.includes(s))) {
        score += 1;
        why.push('same symbol');
      }
    }
    const j = jaccard(qw, words(r.finding));
    if (j >= 0.25) {
      score += 1;
      why.push(`claim words ${j.toFixed(2)}`);
    }
    if (score >= 2) out.push({ row: r, score, why: why.join(', ') });
  }
  return out.sort((a, b) => b.score - a.score || orderKey(b.row) - orderKey(a.row));
}

// ---------------------------------------------------------------- metrics

/**
 * A row's severity: its entry in its review's Severity line, else a "(P1" in its classification, else unknown. An
 * entry `unknown` never hides a level the row's own words give (`check` reports an entry that contradicts them).
 */
export function severityOf(m, r) {
  const rv = m.reviews.find((v) => v.pr === r.pr && v.sha === r.review);
  const written = rv?.severity?.map.get(r.id);
  return (written === 'unknown' ? null : written) ?? r.proseSeverity ?? 'unknown';
}

/** The owner's four relation kinds, without the detail in brackets (STALE_OR_DUPLICATE_REPORT has two causes). */
export const RELATION_KINDS = ['RECURRING', 'UNRESOLVED_REPEAT', 'STALE_OR_DUPLICATE_REPORT', 'SIMILAR_DIFFERENT_CAUSE'];
const kindOf = (k) => k.kind.split(' ')[0];

/** Every figure of the Metrics block; claims are counted once, however many rows repeat them. */
export function metrics(m) {
  const rs = m.rows;
  const count = (xs, f) => xs.filter(f).length;
  const byState = (xs) => Object.fromEntries(STATES.map((s) => [s, count(xs, (x) => x.state === s)]));
  const latestPr = Math.max(...rs.map((r) => r.pr ?? 0));
  const isOpen = (s) => OPEN_STATES.includes(s);
  const sevOf = (r) => severityOf(m, r);
  const reportedKnown = m.reviews.filter((v) => (v.coverage?.findings ?? v.reportedProse) !== null);
  const reported = reportedKnown.reduce((n, v) => n + (v.coverage?.findings ?? v.reportedProse), 0);
  const cov = m.reviews.map((v) => v.coverage);
  const known = (k) => cov.filter((c) => c && c[k] !== null && !Number.isNaN(c[k]));
  const insp = known('inspected').filter((c) => c.notInspected !== null);
  return {
    reviews: m.reviews.length,
    reported,
    reportedReviews: reportedKnown.length,
    rows: rs.length,
    findingsInRows: rs.reduce((n, r) => n + r.groupSize, 0),
    defects: m.defects.length,
    linkOnlyDefects: m.linkOnlyDefects,
    claimsReal: count(m.defects, (d) => !['FALSE_POSITIVE', 'DETECTED'].includes(d.state)),
    claimsFalse: count(m.defects, (d) => d.state === 'FALSE_POSITIVE'),
    claimsUnconfirmed: count(m.defects, (d) => d.state === 'DETECTED'),
    verifiedByNote: count(rs, (r) => r.state === 'VERIFIED' && r.hist.some((e) => e.kind === 'state' && e.state === 'VERIFIED' && /fails at `/.test(e.ref))),
    verifiedByReview: count(rs, (r) => r.state === 'VERIFIED' && r.hist.some((e) => e.kind === 'state' && e.state === 'VERIFIED' && /review `/.test(e.ref) && !/fails at `/.test(e.ref))),
    // claims, not rows: C-25, H6-9 and C-17 are one cleanup
    cleanupsDone: count(m.defects, (d) => d.state === 'FIXED' && d.members.every((x) => x.cleanup)),
    reviewStatus: Object.fromEntries(REVIEW_STATUS.map((s) => [s, count(m.reviews, (v) => (v.coverage?.status ?? 'unknown') === s)])),
    prsWithoutReview: (m.prSections ?? [])
      .filter((s) => s.reviews === 0)
      .map((s) => s.pr)
      .sort((a, b) => a - b),
    repeats: m.reviews.reduce((n, v) => n + (v.coverage?.reRaised.length ?? 0), 0),
    openRepeats: m.reviews.reduce((n, v) => n + (v.coverage?.reRaised.filter((id) => OPEN_STATES.includes(m.byId.get(id)?.state)).length ?? 0), 0),
    groupRows: count(rs, (r) => r.groupSize > 1),
    groupFindings: rs.filter((r) => r.groupSize > 1).reduce((n, r) => n + r.groupSize, 0),
    acceptedRisks: m.defects.filter((d) => d.state === 'ACCEPTED_RISK').map((d) => d.root),
    reopenedIds: rs.filter((r) => r.state === 'REOPENED').map((r) => r.id),
    rowsByState: byState(rs),
    defectsByState: Object.fromEntries(STATES.map((s) => [s, count(m.defects, (d) => d.state === s)])),
    openRows: count(rs, (r) => isOpen(r.state) || r.resolved === 'no'),
    openFindings: rs.filter((r) => isOpen(r.state) || r.resolved === 'no').reduce((n, r) => n + r.groupSize, 0),
    openDefects: count(m.defects, (d) => isOpen(d.state)),
    newInLatestPr: { pr: latestPr, defects: count(m.defects, (d) => m.byId.get(d.root).pr === latestPr), rows: count(rs, (r) => r.pr === latestPr) },
    reopened: { now: count(rs, (r) => r.state === 'REOPENED'), ever: count(rs, (r) => r.hist.some((e) => e.rel.RECURRING.length || e.reopened)) },
    verifiedDefects: count(m.defects, (d) => d.state === 'VERIFIED'),
    verifiedRowsByTest: count(rs, (r) => r.state === 'VERIFIED' && !r.hist.some((e) => e.kind === 'state' && e.state === 'VERIFIED')),
    fixedNotVerified: m.defects.filter((d) => d.state === 'FIXED' && !d.members.every((x) => x.cleanup)).map((d) => d.root),
    falsePositiveDefects: count(m.defects, (d) => d.state === 'FALSE_POSITIVE'),
    falsePositiveRows: count(rs, (r) => r.state === 'FALSE_POSITIVE'),
    duplicateRows: count(rs, (r) => r.relationKinds.some((k) => k.kind !== 'SIMILAR_DIFFERENT_CAUSE')),
    // rows linked to another row, by kind (a row with links of two kinds is counted under each)
    relationRows: Object.fromEntries(RELATION_KINDS.map((k) => [k, count(rs, (r) => r.relationKinds.some((x) => kindOf(x) === k))])),
    awaitingReproduction: {
      rows: count(rs, (r) => effectiveClass(r) === 'NEEDS_REPRODUCTION'),
      findings: rs.filter((r) => effectiveClass(r) === 'NEEDS_REPRODUCTION').reduce((n, r) => n + r.groupSize, 0),
    },
    coverage: {
      withLine: cov.filter(Boolean).length,
      complete: count(cov, (c) => c?.complete === 'yes'),
      partial: count(cov, (c) => c?.complete === 'no'),
      unknown: m.reviews.length - count(cov, (c) => c?.complete === 'yes' || c?.complete === 'no'),
      inspected: insp.reduce((n, c) => n + c.inspected, 0),
      ofReviewable: insp.reduce((n, c) => n + c.inspected + c.notInspected, 0),
      reviewsWithCounts: insp.length,
    },
    highRisk: {
      open: m.defects.filter((d) => isOpen(d.state) && d.members.some((x) => HIGH_RISK.includes(sevOf(x)))).map((d) => d.root),
      accepted: m.defects.filter((d) => d.state === 'ACCEPTED_RISK' && d.members.some((x) => HIGH_RISK.includes(sevOf(x)))).map((d) => d.root),
      openUnknownSeverity: m.defects.filter((d) => isOpen(d.state) && d.members.every((x) => sevOf(x) === 'unknown')).map((d) => d.root),
    },
    verificationKinds: Object.fromEntries(['test', 'test-missing', 'test-file', 'typecheck', 'probe', 'none'].map((k) => [k, count(rs, (r) => r.verification.kind === k)])),
    protectionLost: rs.filter((r) => r.verification.kind === 'test-missing' && ['FIXED', 'VERIFIED', 'FALSE_POSITIVE'].includes(r.state)).map((r) => r.id),
  };
}

export const effectiveClass = (r) => {
  const cls = r.hist.filter((e) => e.kind !== 'state' && e.cls);
  return cls.length ? cls[cls.length - 1].cls : null;
};

export const METRICS_BEGIN = '<!-- graphify-metrics:begin (generated by `npm run graphify -- report --write`; do not edit by hand) -->';
export const METRICS_END = '<!-- graphify-metrics:end -->';

/** The generated block: counts, then the few IDs a reader acts on. Deterministic: no dates, IDs in ledger order. */
export function renderMetrics(x) {
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : 'unknown');
  const st = (o) =>
    STATES.filter((s) => o[s])
      .map((s) => `${s} ${o[s]}`)
      .join(', ');
  const list = (xs) => (xs.length ? xs.join(', ') : 'none');
  const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const byTest = x.verifiedRowsByTest ?? 0;
  return [
    METRICS_BEGIN,
    '',
    'Computed from this file by `scripts/lib/graphify-ledger.mjs`. A claim is a row together with the rows that repeat it',
    '(DUPLICATE of, RECURRING of, or a "same claim" row of Recurring claims); a SIMILAR row is a claim of its own. Graphify',
    'reviews the changed files of one pull request: no figure here describes the whole repository.',
    '',
    '| Measure | Value |',
    '|---|---|',
    `| Reviews recorded | ${x.reviews}; coverage complete ${x.coverage.complete}, partial ${x.coverage.partial}, unknown ${x.coverage.unknown}; status ${Object.entries(x.reviewStatus)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')} |`,
    `| Pull requests with no review recorded | ${list(x.prsWithoutReview)} |`,
    x.reportedReviews === x.reviews
      ? `| Findings as Graphify counted them | ${x.reported} = ${x.findingsInRows} in rows + ${x.repeats} repeats whose row is elsewhere in the same pull request |`
      : `| Findings as Graphify counted them | ${x.reported} in the ${x.reportedReviews} of ${x.reviews} reviews that state a count (the rest unknown); the rows hold ${x.findingsInRows}, and ${x.repeats} repeats have their row elsewhere |`,
    `| Rows | ${x.rows} (${x.groupRows} of them hold ${x.groupFindings} findings whose text is lost) |`,
    `| Distinct claims | ${x.defects}: ${x.claimsReal} real defects, ${x.claimsFalse} false claims, ${x.claimsUnconfirmed} unconfirmed |`,
    `| Decided claims that held | ${x.claimsReal} of ${x.claimsReal + x.claimsFalse} (${pct(x.claimsReal, x.claimsReal + x.claimsFalse)}) |`,
    `| Claims by state | ${st(x.defectsByState)} |`,
    `| Rows by state | ${st(x.rowsByState)} |`,
    `| Open | ${n(x.openDefects, 'claim')}, ${n(x.openRows, 'row')}, ${x.openFindings + x.openRepeats} findings as Graphify counted them |`,
    `| New in pull request ${x.newInLatestPr.pr} | ${n(x.newInLatestPr.defects, 'claim')} (${n(x.newInLatestPr.rows, 'row')}) |`,
    `| Reopened | ${n(x.reopened.now, 'row')} now; ${n(x.reopened.ever, 'row')} ever recorded a recurrence |`,
    `| Verified fixes | ${n(x.verifiedDefects, 'claim')}; rows: ${byTest} by a regression test found at HEAD (pull requests 1–17, no recorded pre-fix run), ${x.verifiedByNote} by a State note naming the commit the test fails at, ${x.verifiedByReview} by a later complete review |`,
    `| Fixed, not verified | ${n(x.fixedNotVerified.length, 'claim')}, and ${n(x.cleanupsDone, 'cleanup claim')} with no test that fails before the cleanup |`,
    `| False positives | ${x.falsePositiveDefects} claims (${x.falsePositiveRows} rows) |`,
    `| Repeat rows, not counted again | ${x.rows - x.defects} |`,
    `| Rows linked to another row, by relation | ${RELATION_KINDS.map((k) => `${k} ${x.relationRows?.[k] ?? 0}`).join(', ')} |`,
    `| Awaiting reproduction | ${x.awaitingReproduction.rows} rows holding ${x.awaitingReproduction.findings} findings |`,
    `| Files inspected, where a review gives both counts | ${x.coverage.inspected} of ${x.coverage.ofReviewable} (${pct(x.coverage.inspected, x.coverage.ofReviewable)}) in ${x.coverage.reviewsWithCounts} reviews |`,
    `| Outstanding high-risk (P0, P1) | open ${x.highRisk.open.length}, accepted ${x.highRisk.accepted.length}; open with unknown severity ${x.highRisk.openUnknownSeverity.length} |`,
    `| Evidence of rows | ${Object.entries(x.verificationKinds)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')} |`,
    '',
    `- Open high-risk: ${list(x.highRisk.open)}.`,
    `- Accepted risks: ${list(x.acceptedRisks)}.`,
    `- Reopened: ${list(x.reopenedIds)}.`,
    `- Fixed, not verified: ${list(x.fixedNotVerified)}.`,
    `- Regression test no longer found: ${list(x.protectionLost)}.`,
    '',
    METRICS_END,
  ].join('\n');
}

/** The committed block, or null (exactly one pair of markers, begin before end; otherwise an error). */
export function committedBlock(text) {
  const b = text.indexOf(METRICS_BEGIN);
  const e = text.indexOf(METRICS_END);
  if (b < 0 && e < 0) return null;
  if (b < 0 || e < b || text.indexOf(METRICS_BEGIN, b + 1) >= 0 || text.indexOf(METRICS_END, e + 1) >= 0) throw new Error('the metrics markers must appear once each, begin before end');
  return text.slice(b, e + METRICS_END.length);
}

/** The text with its block replaced by `block` (the markers must exist: the migration adds them once). */
export function replaceBlock(text, block) {
  const old = committedBlock(text);
  if (old === null) throw new Error('no metrics markers: add "## Metrics" with the two markers once (migration step)');
  return text.replace(old, () => block);
}

// ---------------------------------------------------------------- the format rules (moved from tests/graphify-ledger.test.ts)
//
// The test's `ledgerProblems`, with exactly two changes, both required by the new grammar:
//  1. notes are split at "State: " as well as "Later: ", so a DUPLICATE clause ends before a State note and a State note is
//     not read as a classification (lifecycleProblems checks State notes);
//  2. the Open membership rules (old 15, 18 and 19: unrecorded, NEEDS_REPRODUCTION, STILL_OPEN/FIXED_LATER without a fix,
//     Resolved = no, and no stale Open entry) move to lifecycleProblems, which derives the same set from the states (the
//     same 17 rows on the ledger the rules moved from) and also handles ACCEPTED_RISK, IN_PROGRESS and REOPENED, which the
//     old text rule contradicts. Every other rule and message is unchanged.

/** Hex with at least one digit and one letter: what a commit SHA looks like (review ids are all digits). */
const looksLikeSha = (s) => /^[0-9a-fA-F]{5,}$/.test(s) && /\d/.test(s) && /[a-fA-F]/.test(s);

/**
 * The format problems of the ledger text, as "line N: …": unique IDs, allowed classifications, DUPLICATE targets that
 * exist, `Later:` notes that name their commit, Resolved values, Recurring claims IDs, tracked test files, SHA shapes.
 * `files` are the tracked files.
 */
export function formatProblems(text, files) {
  const bad = [];
  const all = tables(text);
  const findings = all.filter((t) => same(t.header, FINDING_HEADER));
  const open = all.filter((t) => t.section === 'Open' && t.header[0] === 'ID');
  const recurring = all.filter((t) => t.section === 'Recurring claims');
  if (findings.length === 0) bad.push('no table of findings');
  const ids = new Map();
  for (const t of findings)
    for (const r of t.rows) {
      const id = r.cells[0] ?? '';
      if (r.cells.length !== FINDING_HEADER.length) bad.push(`line ${r.line}: ${FINDING_HEADER.length} cells expected, ${r.cells.length} found`);
      if (!id) bad.push(`line ${r.line}: a row with no ID`);
      else if (!ID_RE.test(id)) bad.push(`line ${r.line}: "${id}" is not an ID`);
      else if (ids.has(id)) bad.push(`line ${r.line}: ${id} is used twice (first on line ${ids.get(id)})`);
      else ids.set(id, r.line);
    }
  const openIds = new Map();
  for (const t of open)
    for (const r of t.rows) {
      const id = r.cells[0] ?? '';
      if (!ids.has(id)) bad.push(`line ${r.line}: Open lists ${id || 'a row with no ID'}, which no finding row has`);
      else if (openIds.has(id)) bad.push(`line ${r.line}: Open lists ${id} twice`);
      else openIds.set(id, r.line);
    }
  for (const t of findings) {
    if (!/`[0-9a-f]{7,40}`/.test(t.heading)) bad.push(`heading "${t.heading}": names no reviewed SHA`);
    for (const r of t.rows) {
      const [id, , , classification = '', , thread = '', resolved = ''] = r.cells;
      if (!id || ids.get(id) !== r.line) continue;
      const at = `line ${r.line}: ${id}`;
      // change 1: split at State: too; State notes are checked by lifecycleProblems
      const parts = classification.split(/\s*\b(?=(?:Later|State): )/);
      parts.forEach((part, i) => {
        if (part.startsWith('State: ')) return;
        const note = i > 0 ? part.slice('Later: '.length) : part;
        const word = /^[A-Z_]+/.exec(note)?.[0] ?? '';
        const unrecorded = i === 0 && note.startsWith('not recorded');
        if (!unrecorded && !CLASSIFICATIONS.includes(word)) bad.push(`${at}: "${note}" does not start with a classification`);
        if (i > 0 && !/`[0-9a-f]{7,40}`/.test(note)) bad.push(`${at}: the later classification "${note}" names no commit`);
        else if (i > 0 && !LATER_RE.test(note)) bad.push(`${at}: the later classification "${note}" does not read "<CLASSIFICATION> in|at \`<commit>\`"`);
        for (const m of note.matchAll(/\bDUPLICATE of ([^;(]*)/g)) {
          const targets = splitIds(m[1]);
          if (targets.length === 0) bad.push(`${at}: a DUPLICATE that names no row`);
          for (const d of targets) {
            if (d === id) bad.push(`${at}: a DUPLICATE of itself`);
            else if (!ids.has(d)) bad.push(`${at}: a DUPLICATE of ${d}, which no row has`);
          }
        }
      });
      const inline = thread.includes('#discussion_r');
      if (!['yes', 'no', 'n/a'].includes(resolved)) bad.push(`${at}: Resolved is "${resolved}", not yes, no or n/a`);
      else if (inline === (resolved === 'n/a')) bad.push(`${at}: Resolved is ${resolved} for ${inline ? 'an inline thread' : 'a summary finding'}`);
      // change 2: Open membership is lifecycleProblems' rule
    }
  }
  for (const t of recurring) {
    const col = t.header.findIndex((h) => h.startsWith('Raised as'));
    if (col < 0) {
      bad.push(`"${t.heading}": no "Raised as" column`);
      continue;
    }
    for (const r of t.rows) {
      const named = (r.cells[col] ?? '')
        .replace(/\([^)]*\)/g, '')
        .split(/,|\band\b/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (named.length === 0) bad.push(`line ${r.line}: a recurring claim raised as no row`);
      for (const id of named) if (!ids.has(id)) bad.push(`line ${r.line}: a recurring claim raised as ${id}, which no row has`);
    }
  }
  text.split('\n').forEach((ln, i) => {
    for (const m of ln.matchAll(/`(tests\/[^`\s]+)`/g)) if (!files.has(m[1])) bad.push(`line ${i + 1}: ${m[1]} is not a tracked file`);
    const ws = [...ln.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).concat(ln.replace(/`[^`]*`/g, ' ').match(/\b[0-9a-fA-F]{5,}\b/g) ?? []);
    for (const w of ws) if (looksLikeSha(w) && !SHA_RE.test(w)) bad.push(`line ${i + 1}: ${w} looks like a SHA but is not 7 to 40 lowercase hex digits`);
  });
  return bad;
}

// ---------------------------------------------------------------- the whole check

/**
 * Whether the committed metrics block (if the file has one) is the one the file gives; a broken marker pair is a problem.
 * `opts` as for `model` (the real ledger keeps the default, rule A frozen at its baseline).
 */
export function blockProblems(text, sources, opts = {}) {
  let block;
  try {
    block = committedBlock(text);
  } catch (e) {
    return [`metrics: ${e.message}`];
  }
  if (block === null) return [];
  return block === renderMetrics(metrics(model(text, sources, opts))) ? [] : ['metrics: the committed block differs from the one this file gives: run `npm run graphify -- report --write`'];
}

/**
 * Every problem of the ledger text: the format rules, the lifecycle rules on its model, and the metrics block. `files`
 * are the tracked files; `ctx` as for lifecycleProblems. `ctx.sources` gives the model its test files: without them no
 * quoted title is found, which closes no open row but changes the block of a file that has one.
 */
export function ledgerProblems(text, files, ctx = {}) {
  const sources = ctx.sources ?? (() => null);
  return [...formatProblems(text, files), ...lifecycleProblems(model(text, sources), { tracked: files, ...ctx }), ...blockProblems(text, sources)];
}

// ---------------------------------------------------------------- what the ledger says about one commit, and the next ID

/** The recorded review of commit `sha` (a full or abbreviated SHA of at least 7 hex digits), or null. */
export function reviewOf(m, sha) {
  if (!SHA_RE.test(sha)) throw new Error(`"${sha}" is not a SHA of 7 to 40 lowercase hex digits`);
  return m.reviews.find((v) => sha.startsWith(v.sha) || v.sha.startsWith(sha) || v.fullSha === sha) ?? null;
}

/**
 * One line on what the ledger records for commit `sha`: whether a review of it is recorded, with its coverage and the
 * findings Graphify counted, and the open claims. From the ledger text only (no git, no test files). A recorded review
 * is never called passed: the line says what was recorded, "coverage not recorded" for a review with no Coverage line,
 * and "coverage unknown" when its Coverage line cannot say how complete it was.
 */
export function graphifyLedgerLine(text, sha) {
  const m = model(text, () => null);
  const rv = reviewOf(m, sha);
  const x = metrics(m);
  const open = `open claims ${x.openDefects} (high-risk ${x.highRisk.open.length}, severity unknown ${x.highRisk.openUnknownSeverity.length})`;
  const short = sha.slice(0, 7);
  if (!rv) return `ledger: no review of \`${short}\` recorded; ${open}`;
  const complete = rv.coverage?.complete;
  const cov = !rv.coverage ? 'not recorded' : complete === 'yes' ? 'complete' : complete === 'no' ? 'partial' : 'unknown';
  const n = rv.coverage?.findings ?? rv.reportedProse;
  const findings = typeof n === 'number' && !Number.isNaN(n) ? `${n} finding${n === 1 ? '' : 's'}` : 'findings unknown';
  return `ledger: review of \`${short}\` recorded (pull request ${rv.pr}, review ${rv.n}; coverage ${cov}; ${findings}); ${open}`;
}

/** The ID the next finding of pull request `pr` gets: P<pr>-<n>, one above the highest recorded. */
export function nextId(m, pr) {
  const re = new RegExp(`^P${pr}-(\\d+)$`);
  return `P${pr}-${Math.max(0, ...m.rows.map((r) => Number(re.exec(r.id)?.[1] ?? 0))) + 1}`;
}

// ---------------------------------------------------------------- coverage from Graphify's own records (read by `graphify coverage`)

const PLACEHOLDER = /^Review started for this commit/;
const RATE_LIMITED = /^New commits not reviewed yet/;

/**
 * What Graphify's check runs on one commit say about its review: the `check_runs` of
 * GET repos/{owner}/{repo}/commits/{sha}/check-runs?check_name=Graphify&filter=all. The newest run with a result is read
 * (a placeholder "Review started" run has none; "New commits not reviewed yet" is a rate limit). The status comes from
 * the "**Code review:**" line, the "did not finish" text of the review or the run's title, never from the formal
 * verification part, which can also say "did not finish". A value no text states is left out, never guessed.
 */
export function checkRunCoverage(runs) {
  const all = (runs ?? []).filter((c) => (c.name ?? 'Graphify') === 'Graphify');
  const newest = (xs) => [...xs].sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))[0];
  // a run still queued or in progress has no result yet, whatever its title says
  const finished = (c) => c.status === undefined || c.status === 'completed';
  const done = newest(all.filter((c) => finished(c) && !PLACEHOLDER.test(c.output?.title ?? '') && !RATE_LIMITED.test(c.output?.title ?? '')));
  if (!done) {
    const limited = newest(all.filter((c) => RATE_LIMITED.test(c.output?.title ?? '')));
    if (limited) return { id: limited.id, sha: limited.head_sha, conclusion: limited.conclusion, title: limited.output.title, status: 'rate-limited' };
    const started = newest(all);
    return started ? { id: started.id, sha: started.head_sha, conclusion: started.conclusion, title: started.output?.title, pending: true } : null;
  }
  const strip = (s) => String(s ?? '').replace(/<!-- graphify-fv:start -->[\s\S]*?<!-- graphify-fv:end -->/g, ' ');
  const summary = strip(done.output?.summary);
  const t = `${summary}\n${strip(done.output?.text)}`.replace(/\\([.\-`_*()[\]])/g, '$1');
  const o = { id: done.id, sha: done.head_sha, conclusion: done.conclusion, title: done.output?.title };
  let x;
  if (/Graphify did not finish reviewing this commit|Findings from the part that ran/.test(t) || /review did not finish/.test(o.title ?? '')) o.status = 'unfinished';
  else if (/\*\*Code review:\*\* the investigation completed/.test(t)) o.status = 'completed';
  // a run GitHub cancelled, timed out or skipped, whose text states no outcome. Its conclusion "failure" is Graphify's
  // verdict "Fix before merging" on a finished review, never a failed review.
  else if (['cancelled', 'timed_out', 'stale'].includes(done.conclusion)) o.status = 'failed';
  else if (done.conclusion === 'skipped') o.status = 'skipped';
  if ((x = /(\d+) of (\d+) changed files were not inspected/.exec(t))) [o.notInspected, o.changed, o.inspected] = [Number(x[1]), Number(x[2]), Number(x[2]) - Number(x[1])];
  if ((x = /(\d+) issues? found/.exec(t))) o.findings = Number(x[1]);
  else if (/completed and reported no issues|No issues reported/.test(t)) o.findings = 0;
  const countLine = summary.split('\n').find((l) => /^\d+ (?:P[0-3]\b|cleanup suggestion)/.test(l.trim()));
  if (countLine) {
    o.counts = {};
    for (const c of countLine.matchAll(/(\d+) (P[0-3])\b/g)) o.counts[c[2]] = (o.counts[c[2]] ?? 0) + Number(c[1]);
    for (const c of countLine.matchAll(/(\d+) cleanup suggestions?/g)) o.counts.cleanup = (o.counts.cleanup ?? 0) + Number(c[1]);
    // a bug with no P level ("1 P2, 1 P3 bugs, 1 unranked") is one of the issues found. "N preexisting" says how many
    // of the bugs were already in the code before the pull request: they are among the bugs counted, never extra ones
    // (review 2 of pull request 4: the check run's "2 P2 bugs · 1 preexisting" and "2 issues found", and its summary
    // review's "2 bugs (1 preexisting)" above its two P2 findings)
    for (const c of countLine.matchAll(/(\d+) unranked\b/g)) o.counts.unranked = (o.counts.unranked ?? 0) + Number(c[1]);
    for (const c of countLine.matchAll(/(\d+) preexisting\b/g)) o.counts.preexisting = (o.counts.preexisting ?? 0) + Number(c[1]);
  }
  if ((x = /(\d+) (?:earlier findings? )?not re-checked/.exec(t))) o.notRechecked = Number(x[1]);
  if ((x = /(\d+) of (\d+) earlier findings? resolved/.exec(t))) o.rechecked = Number(x[2]);
  return o;
}

/**
 * What Graphify's summary review on a pull request says about the review of `sha`. The summary review is rewritten for
 * each new head, so it is read only when its footer ("Reviewed `<sha>`") names that commit; otherwise null.
 */
export function summaryReviewCoverage(body, sha) {
  const text = String(body ?? '');
  const reviewed = /Reviewed `([0-9a-f]{7,40})`/.exec(text)?.[1];
  if (!reviewed || !(sha.startsWith(reviewed) || reviewed.startsWith(sha))) return null;
  const o = { reviewed };
  let x;
  if ((x = /(\d+) of (\d+) changed files inspected/.exec(text))) [o.inspected, o.changed, o.notInspected] = [Number(x[1]), Number(x[2]), Number(x[2]) - Number(x[1])];
  if ((x = /We didn[’']t review (\d+) files? that aren[’']t source code/.exec(text))) o.nonSource = Number(x[1]);
  if ((x = /only in what was pushed since the last review \(([0-9a-f]{7,40})\)/.exec(text))) o.scope = `incremental since \`${x[1]}\``;
  else if (/the whole pull request was reviewed again/.test(text)) o.scope = 'whole';
  // incremental, but the summary names no commit: the scope stays unknown and the caller says so
  else if (/we only re-checked the open review comments/.test(text)) o.incrementalWithoutCommit = true;
  if ((x = /(\d+) earlier findings? not re-checked/.exec(text))) o.notRechecked = Number(x[1]);
  if ((x = /(\d+) of (\d+) earlier findings? resolved/.exec(text))) o.rechecked = Number(x[2]);
  return o;
}

/**
 * The finding counts of a check run in words: "3 P2 bugs, 2 cleanup suggestions", "1 P1, 1 P2 bugs", "1 P2, 1 unranked
 * bugs", "4 P2 bugs, 1 of them preexisting". Graphify's "N preexisting" says how many of the bugs it counted were in the
 * code before the pull request, so it is named after the bugs and adds nothing to the count.
 */
export function countsText(counts) {
  if (!counts) return '';
  const levels = ['P0', 'P1', 'P2', 'P3', 'unranked'].filter((p) => counts[p]);
  const bugs = levels.reduce((n, p) => n + counts[p], 0);
  const parts = [];
  if (levels.length) parts.push(`${levels.map((p) => `${counts[p]} ${p}`).join(', ')} bug${bugs === 1 ? '' : 's'}`);
  if (counts.preexisting) parts.push(levels.length ? `${counts.preexisting} of them preexisting` : `${counts.preexisting} preexisting`);
  if (counts.cleanup) parts.push(`${counts.cleanup} cleanup suggestion${counts.cleanup === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/** A Coverage line from what is known (`complete` is derived, every value not given is `unknown`). */
export function coverageLine(c) {
  const v = (x) => (x === undefined || x === null ? 'unknown' : String(x));
  const complete = expectedComplete({ status: c.status ?? 'unknown', scope: c.scope ?? 'unknown', notInspected: typeof c.notInspected === 'number' ? c.notInspected : null });
  const detail = countsText(c.counts);
  const vals = {
    status: v(c.status),
    scope: v(c.scope),
    changed: v(c.changed),
    inspected: v(c.inspected),
    'not inspected': v(c.notInspected),
    'non-source': v(c.nonSource),
    complete,
    findings: typeof c.findings === 'number' ? `${c.findings}${detail ? ` (${detail})` : ''}` : 'unknown',
    're-checked': v(c.rechecked),
    'not re-checked': v(c.notRechecked),
    're-raised': Array.isArray(c.reRaised) ? (c.reRaised.length ? c.reRaised.join(', ') : 'none') : 'unknown',
    source: c.source || 'unknown',
  };
  return `Coverage: ${COVERAGE_FIELDS.map((f) => `${f} ${vals[f]}`).join('; ')}.`;
}

// ---------------------------------------------------------------- verification by a test run (read by `graphify verify`)

/**
 * A failure that shows the test never reached the code it pins: a missing export, module, function or name at the
 * old commit (the test file is HEAD's copy). Anything else (an assertion, a thrown error of the code, a timeout) may
 * be the defect, and the printed failure is read at triage: the root cause is a triage judgment, not this check's.
 */
export const NOT_REACHED = /does not provide an export named|Cannot find (?:module|package)|Failed to (?:load|resolve)|is not a (?:function|constructor)\b|is not defined\b|^SyntaxError\b/m;

/**
 * Whether two vitest JSON reports (`--reporter=json`) show the quoted test `title` failing at the commit before the fix
 * and passing at HEAD. Only that pair is conclusive. A test that did not run (not found, skipped, or a file that does
 * not load at the old commit, which proves nothing about the fix) is not, nor one whose every failure before the fix
 * shows it never reached the code (NOT_REACHED).
 */
export function verifyOutcome(before, after, title) {
  const ran = (report) =>
    (report?.testResults ?? []).flatMap((f) =>
      (f.assertionResults ?? []).filter((a) => titleMatches(a.title ?? '', title)).map((a) => ({ status: a.status, name: a.fullName ?? a.title, failureMessages: a.failureMessages ?? [] })),
    );
  const fileErrors = (report) => (report?.testResults ?? []).filter((f) => f.status === 'failed' && !(f.assertionResults ?? []).length).map((f) => String(f.message ?? '').split('\n')[0]);
  const statuses = (xs) => xs.map((x) => x.status).join(', ');
  const b = ran(before);
  const a = ran(after);
  if (!b.length) {
    const errs = fileErrors(before);
    return { conclusive: false, reason: `the test did not run before the fix${errs.length ? ` (its file did not load: ${errs.join('; ')})` : ' (not found or skipped)'}` };
  }
  if (!a.length) return { conclusive: false, reason: 'the test did not run at HEAD' };
  if (!b.some((x) => x.status === 'failed')) return { conclusive: false, reason: `before the fix it did not fail (${statuses(b)})` };
  if (!a.every((x) => x.status === 'passed')) return { conclusive: false, reason: `at HEAD it did not pass (${statuses(a)})` };
  const failures = b.filter((x) => x.status === 'failed').flatMap((x) => x.failureMessages.map(String));
  const names = [...new Set([...b, ...a].map((x) => x.name))];
  if (failures.length && failures.every((f) => NOT_REACHED.test(f.split('\n')[0])))
    return { conclusive: false, reason: `before the fix it failed without reaching the code (${failures[0].split('\n')[0]})`, failures, names };
  return { conclusive: true, reason: `failed before the fix (${statuses(b)}), passed at HEAD (${statuses(a)})`, failures, names };
}

/**
 * The State note `graphify verify` prints for a conclusive run: the test, and the commit it fails at. It reads "at"
 * the commit whose tree the test passed in (HEAD), as rule 6 uses "at" for the commit the evidence was taken at; the
 * notes written before this change read "in" with the same meaning (rule 8).
 */
export function verifiedNote({ head, file, title, failsAt }) {
  return `State: VERIFIED at \`${head.slice(0, 7)}\` (\`${file}\` "${title.replace(/\|/g, '\\|')}" fails at \`${failsAt.slice(0, 7)}\`)`;
}

/** The (file, title, fails-at) pairs that the State: VERIFIED notes of a row name: what `graphify verify --recheck` runs again. */
export function notedTests(row) {
  const out = [];
  for (const e of row.hist) {
    if (e.kind !== 'state' || e.state !== 'VERIFIED') continue;
    const failsAt = /fails at `([0-9a-f]{7,40})`/.exec(e.ref ?? '')?.[1];
    if (!failsAt) continue;
    for (const q of quotedTests(e.ref)) for (const title of q.titles) out.push({ file: q.file, title, failsAt });
  }
  return out;
}
