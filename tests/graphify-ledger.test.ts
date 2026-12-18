/**
 * Format of the Graphify review ledger (docs/reviews/GRAPHIFY_LEDGER.md, CLAUDE.md "Graphify findings"): every finding
 * row has a unique ID and an allowed classification, a DUPLICATE names a row that exists, every named test file is
 * tracked, every SHA is 7 to 40 lowercase hex digits, a later classification names the commit it was made in or checked
 * at ("Later: FALSE_POSITIVE at `abc1234`"), and a finding that is still open (no classification on record, a
 * STILL_OPEN with no fix commit, a NEEDS_REPRODUCTION or an unresolved thread) is listed under "Open", which names no
 * other finding. No network: the ledger is checked as text against the tracked files.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const LEDGER = 'docs/reviews/GRAPHIFY_LEDGER.md';

/** The classifications CLAUDE.md allows; a row may combine two ("FALSE_POSITIVE; DUPLICATE of G7-36"). */
export const CLASSIFICATIONS = ['FIXED_LATER', 'STILL_OPEN', 'FALSE_POSITIVE', 'DUPLICATE', 'SUPERSEDED_BY_REFACTOR', 'NEEDS_REPRODUCTION', 'STALE_REVIEW_OR_INDEX'];

/** The header of a table of findings, one table per review round. */
export const FINDING_HEADER = ['ID', 'Where', 'Finding (own words)', 'Classification', 'Evidence', 'Thread', 'Resolved'];

/** G7-12, H6-3, C-24 item 7, PR3#2, R8-P1-production-447. */
const ID_RE = /^[A-Z][A-Za-z0-9]*(?:[-#][A-Za-z0-9]+)*(?: item \d+)?$/;
const SHA_RE = /^[0-9a-f]{7,40}$/;
/** A fix commit named in a row: "fixed in `abc1234`", "fix `abc1234`". */
const FIX_RE = /\b[Ff]ix(?:ed)?(?: in)?:? `[0-9a-f]{7,40}`/;
/**
 * A later note: "FIXED_LATER in `abc1234`" (the commit that changed the outcome) or "FALSE_POSITIVE at `abc1234`" (the
 * commit whose code the evidence was taken at), optionally followed by "; DUPLICATE of <id>".
 */
const LATER_RE = /^[A-Z_]+ (?:in|at) `[0-9a-f]{7,40}`/;
/** Hex with at least one digit and one letter: what a commit SHA looks like (review ids are all digits). */
const looksLikeSha = (s: string) => /^[0-9a-fA-F]{5,}$/.test(s) && /\d/.test(s) && /[a-fA-F]/.test(s);

export interface LedgerRow {
  line: number;
  cells: string[];
}

export interface LedgerTable {
  /** The nearest heading above the table, without its #s. */
  heading: string;
  /** The level-2 section the table is in ("Open", "Recurring claims", "Pull request 7"). */
  section: string;
  header: string[];
  rows: LedgerRow[];
}

/** The cells of a Markdown table row, split at each `|` that is not escaped as `\|`. */
export function cells(line: string): string[] {
  const out: string[] = [];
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
export function tables(text: string): LedgerTable[] {
  const out: LedgerTable[] = [];
  let heading = '';
  let section = '';
  let table: LedgerTable | undefined;
  text.split('\n').forEach((ln, i) => {
    const h = /^(#{1,6})\s+(.*)$/.exec(ln);
    if (h) {
      heading = h[2].trim();
      if (h[1].length <= 2) section = heading;
      table = undefined;
    } else if (!ln.startsWith('|')) {
      table = undefined;
    } else if (!table) {
      table = { heading, section, header: cells(ln), rows: [] };
      out.push(table);
    } else if (!/^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(ln)) {
      table.rows.push({ line: i + 1, cells: cells(ln) });
    }
  });
  return out;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The classification as first recorded, then each later reclassification ("Later: FALSE_POSITIVE in `abc1234`"). */
const notes = (cell: string) => cell.split(/\s*\bLater: /);
const firstWord = (note: string) => /^[A-Z_]+/.exec(note)?.[0] ?? '';

/** The row IDs a "DUPLICATE of A, B and C" clause names (the clause ends at ";", "(" or the end of the cell). */
function duplicateTargets(note: string): string[][] {
  return [...note.matchAll(/\bDUPLICATE of ([^;(]*)/g)].map((m) =>
    m[1]
      .split(/,|\band\b|\//)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/** Every problem the ledger text has, as "line N: …". `files` are the tracked files. */
export function ledgerProblems(text: string, files: Set<string>): string[] {
  const bad: string[] = [];
  const all = tables(text);
  const findings = all.filter((t) => same(t.header, FINDING_HEADER));
  const open = all.filter((t) => t.section === 'Open' && t.header[0] === 'ID');
  const recurring = all.filter((t) => t.section === 'Recurring claims');
  if (findings.length === 0) bad.push('no table of findings');

  const ids = new Map<string, number>();
  for (const t of findings) {
    for (const r of t.rows) {
      const id = r.cells[0] ?? '';
      if (r.cells.length !== FINDING_HEADER.length) bad.push(`line ${r.line}: ${FINDING_HEADER.length} cells expected, ${r.cells.length} found`);
      if (!id) bad.push(`line ${r.line}: a row with no ID`);
      else if (!ID_RE.test(id)) bad.push(`line ${r.line}: "${id}" is not an ID`);
      else if (ids.has(id)) bad.push(`line ${r.line}: ${id} is used twice (first on line ${ids.get(id)})`);
      else ids.set(id, r.line);
    }
  }
  const openIds = new Map<string, number>();
  for (const t of open) {
    for (const r of t.rows) {
      const id = r.cells[0] ?? '';
      if (!ids.has(id)) bad.push(`line ${r.line}: Open lists ${id || 'a row with no ID'}, which no finding row has`);
      else if (openIds.has(id)) bad.push(`line ${r.line}: Open lists ${id} twice`);
      else openIds.set(id, r.line);
    }
  }

  for (const t of findings) {
    if (!/`[0-9a-f]{7,40}`/.test(t.heading)) bad.push(`heading "${t.heading}": names no reviewed SHA`);
    for (const r of t.rows) {
      const [id, , , classification = '', evidence = '', thread = '', resolved = ''] = r.cells;
      if (!id || ids.get(id) !== r.line) continue;
      const at = `line ${r.line}: ${id}`;
      const ns = notes(classification);
      const effective = ns[ns.length - 1];
      ns.forEach((note, i) => {
        const word = firstWord(note);
        const unrecorded = i === 0 && note.startsWith('not recorded');
        if (!unrecorded && !CLASSIFICATIONS.includes(word)) bad.push(`${at}: "${note}" does not start with a classification`);
        if (i > 0 && !/`[0-9a-f]{7,40}`/.test(note)) bad.push(`${at}: the later classification "${note}" names no commit`);
        else if (i > 0 && !LATER_RE.test(note)) bad.push(`${at}: the later classification "${note}" does not read "<CLASSIFICATION> in|at \`<commit>\`"`);
        for (const targets of duplicateTargets(note)) {
          if (targets.length === 0) bad.push(`${at}: a DUPLICATE that names no row`);
          for (const d of targets) {
            if (d === id) bad.push(`${at}: a DUPLICATE of itself`);
            else if (!ids.has(d)) bad.push(`${at}: a DUPLICATE of ${d}, which no row has`);
          }
        }
      });
      const word = firstWord(effective);
      const unrecorded = effective.startsWith('not recorded');
      const noFix = ['STILL_OPEN', 'FIXED_LATER'].includes(word) && !FIX_RE.test(evidence) && !FIX_RE.test(classification);
      const inline = thread.includes('#discussion_r');
      const listed = openIds.has(id);
      if (unrecorded && !listed) bad.push(`${at}: no classification on record, but not listed under Open`);
      if (word === 'NEEDS_REPRODUCTION' && !listed) bad.push(`${at}: NEEDS_REPRODUCTION, but not listed under Open`);
      if (noFix && !listed) bad.push(`${at}: ${word} names no fix commit and is not listed under Open`);
      if (!['yes', 'no', 'n/a'].includes(resolved)) bad.push(`${at}: Resolved is "${resolved}", not yes, no or n/a`);
      else if (inline === (resolved === 'n/a')) bad.push(`${at}: Resolved is ${resolved} for ${inline ? 'an inline thread' : 'a summary finding'}`);
      if (resolved === 'no' && !listed) bad.push(`${at}: an unresolved thread, but not listed under Open`);
      const stillOpen = unrecorded || word === 'NEEDS_REPRODUCTION' || noFix || resolved === 'no';
      if (listed && !stillOpen) bad.push(`line ${openIds.get(id)}: Open lists ${id}, whose row is classified, fixed or resolved`);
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
        .map((s) => s.trim())
        .filter(Boolean);
      if (named.length === 0) bad.push(`line ${r.line}: a recurring claim raised as no row`);
      for (const id of named) if (!ids.has(id)) bad.push(`line ${r.line}: a recurring claim raised as ${id}, which no row has`);
    }
  }

  text.split('\n').forEach((ln, i) => {
    for (const m of ln.matchAll(/`(tests\/[^`\s]+)`/g)) if (!files.has(m[1])) bad.push(`line ${i + 1}: ${m[1]} is not a tracked file`);
    const words = [...ln.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).concat(ln.replace(/`[^`]*`/g, ' ').match(/\b[0-9a-fA-F]{5,}\b/g) ?? []);
    for (const w of words) if (looksLikeSha(w) && !SHA_RE.test(w)) bad.push(`line ${i + 1}: ${w} looks like a SHA but is not 7 to 40 lowercase hex digits`);
  });
  return bad;
}

const tracked = () => new Set(execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean));

describe('Graphify ledger', () => {
  it('has a valid row for each finding, and lists every finding still open under Open', () => {
    const text = fs.readFileSync(LEDGER, 'utf8');
    expect(ledgerProblems(text, tracked())).toEqual([]);
    const all = tables(text);
    const rows = all.filter((t) => same(t.header, FINDING_HEADER)).flatMap((t) => t.rows);
    expect(rows.length).toBeGreaterThan(140);
    expect(all.filter((t) => t.section === 'Recurring claims').flatMap((t) => t.rows).length).toBeGreaterThanOrEqual(19);
    expect(all.filter((t) => t.section === 'Open').flatMap((t) => t.rows).length).toBeGreaterThan(0);
  });

  it('the checker still catches bad rows', () => {
    const head = `| ${FINDING_HEADER.join(' | ')} |\n|---|---|---|---|---|---|---|`;
    const thread = '[r1](https://github.com/o/r/pull/1#discussion_r1)';
    const text = [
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
      '| A-2 | w | f | STILL_OPEN | none | summary only | n/a |', // 14: no fix, not under Open → caught
      '| A-3 | w | f | WONTFIX | x | summary only | n/a |', // 15: not a classification → caught
      '| A-4 | w | f | FALSE_POSITIVE; DUPLICATE of A-1 and Q-7 | x | summary only | n/a |', // 16: Q-7 → caught
      '| A-1 | w | f | FALSE_POSITIVE | x | summary only | n/a |', // 17: ID twice → caught
      '|  | w | f | FALSE_POSITIVE | x | summary only | n/a |', // 18: no ID → caught
      '| A-5 | w | f | FALSE_POSITIVE | `tests/nowhere.test.ts` | summary only | n/a |', // 19: untracked → caught
      '| A-6 | w | f | FIXED_LATER | fixed in `ABC1234` | summary only | n/a |', // 20: upper-case SHA, so no fix → caught twice
      '| A-7 | w | f | not recorded (never triaged) | x | summary only | n/a |', // 21: not under Open → caught
      `| A-8 | w | f | FALSE_POSITIVE | x | ${thread} | n/a |`, // 22: inline thread with n/a → caught
      '| A-9 | w | f | STILL_OPEN | fixed in `abc1234` | summary only | n/a |', // 23: ok, but listed under Open → caught there
      '| A-10 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE in `abc1234` | x | summary only | n/a |', // 24: ok
      '| A-11 | w | f | FALSE_POSITIVE Later: STILL_OPEN | x | summary only | n/a |', // 25: note with no commit, no fix → caught twice
      '| A-12 | w | f | DUPLICATE of A-12 | x | summary only | n/a |', // 26: itself → caught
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
      '| A-9 | 1 | `abc1234` | x | y |', // 39: classified and fixed → caught
      '| B-1 | 1 | `abc12` | x | y |', // 40: SHA too short → caught
      '| Q-1 | 1 | `abc1234` | x | y |', // 41: no such row → caught
    ].join('\n');
    expect(ledgerProblems(text, new Set(['tests/docs.test.ts']))).toEqual([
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
    ]);
  });

  it('accepts a classification made later at the commit it was checked at, and keeps a STILL_OPEN with no fix under Open', () => {
    const head = `| ${FINDING_HEADER.join(' | ')} |\n|---|---|---|---|---|---|---|`;
    const text = [
      '## Pull request 1', // 1
      '',
      '### Review 1 of `abc1234`',
      '',
      head, // 5, 6
      '| A-1 | w | f | not recorded (outcome on record) Later: FALSE_POSITIVE at `abc1234` | x. Later, at `abc1234`: a probe | summary only | n/a |', // 7: ok, no fix commit needed
      '| A-2 | w | f | NEEDS_REPRODUCTION Later: STILL_OPEN at `abc1234` | reproduced at HEAD; fix pending | summary only | n/a |', // 8: ok (under Open)
      '| A-3 | w | f | not recorded (outcome on record) Later: FIXED_LATER at `abc1234`; DUPLICATE of A-1 | fixed in `def5678` | summary only | n/a |', // 9: ok
      '| A-4 | w | f | not recorded (outcome on record) Later: FIXED_LATER at `abc1234` | cleanup applied in `def5678` | summary only | n/a |', // 10: no "fixed in" → caught
      '| A-5 | w | f | NEEDS_REPRODUCTION Later: STILL_OPEN at `abc1234` | reproduced at HEAD; fix pending | summary only | n/a |', // 11: not under Open → caught
      '| A-6 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE, checked on `abc1234` | x | summary only | n/a |', // 12: not the form → caught
      '| A-7 | w | f | not recorded (never triaged) Later: FALSE_POSITIVE at HEAD | x | summary only | n/a |', // 13: no commit → caught
      '| A-8 | w | f | STILL_OPEN (cleanup; not applied) | x | summary only | n/a |', // 14: ok (under Open)
      '',
      '## Open',
      '',
      '| ID | Pull request | Reviewed | Why it is open | What closes it |',
      '|---|---|---|---|---|',
      '| A-2 | 1 | `abc1234` | STILL_OPEN: reproduced at HEAD; fix pending | a fix |', // 20
      '| A-8 | 1 | `abc1234` | STILL_OPEN (cleanup) at HEAD, not applied | the cleanup |', // 21
    ].join('\n');
    expect(ledgerProblems(text, new Set())).toEqual([
      'line 10: A-4: FIXED_LATER names no fix commit and is not listed under Open',
      'line 11: A-5: STILL_OPEN names no fix commit and is not listed under Open',
      'line 12: A-6: the later classification "FALSE_POSITIVE, checked on `abc1234`" does not read "<CLASSIFICATION> in|at `<commit>`"',
      'line 13: A-7: the later classification "FALSE_POSITIVE at HEAD" names no commit',
    ]);
  });

  it('splits cells at unescaped pipes only, and keeps each table with its heading and section', () => {
    expect(cells('| a | b \\| c | `d` |')).toEqual(['a', 'b | c', '`d`']);
    const t = tables(['## S', '', '### H `abc1234`', '', '| X | Y |', '|---|---|', '| 1 | 2 |', '', 'text', '| P |', '|---|', '| q |'].join('\n'));
    expect(t.map((x) => [x.section, x.heading, x.header, x.rows])).toEqual([
      ['S', 'H `abc1234`', ['X', 'Y'], [{ line: 7, cells: ['1', '2'] }]],
      ['S', 'H `abc1234`', ['P'], [{ line: 12, cells: ['q'] }]],
    ]);
  });
});
