/**
 * The data-format registry (docs/architecture/data-formats.json) agrees with the source tree (Stage III Part VI
 * (global stage 4), X18; docs/architecture/CROSS_STAGE_WEAKNESSES.md W6):
 *
 * - every `fae.<area>[.<name>]/<n>` id a file under src names (TypeScript or Python, code or comment) has a row, and
 *   every row an id the tree still names;
 * - a row's owner holds the id as a code literal (a string that is the id and nothing else) and declares the row's
 *   constant for it; an id no code holds is a `prose` row with a note;
 * - every writer and reader exists and names the id or a TypeScript constant declared for it;
 * - an id a Python file writes has a TypeScript reader that names it, or says why not (`uncheckedByReader`): the two
 *   sides of a Blender export cannot drift apart unseen;
 * - each row of the other versioning conventions still matches its file.
 */
import fs from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { lineAt, pythonCode, sourceFiles, type Source } from './helpers/source-files.js';

const REGISTRY = 'docs/architecture/data-formats.json';
const KINDS = ['document', 'key', 'contract', 'prose'] as const;

export interface Format {
  id: string;
  kind: (typeof KINDS)[number];
  owner: string | null;
  constant: string | null;
  writers: string[];
  readers: string[];
  what: string;
  uncheckedByReader?: string;
  note?: string;
}
export interface Convention {
  name: string;
  file: string;
  match: string;
  what: string;
}
export interface Registry {
  formats: Format[];
  conventions: Convention[];
}

const ID = /fae\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\/\d+/g;
const WHOLE_ID = new RegExp(`^${ID.source}$`);

/** The ids a file holds as code literals, each with the constant it is declared as (`const X = 'id'`), if any. */
export function literalsOf(f: Source): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const add = (id: string, constant: string | null) => {
    if (!out.get(id)) out.set(id, constant);
  };
  if (f.file.endsWith('.py')) {
    const code = pythonCode(f.text);
    for (const m of code.matchAll(/(['"])([^'"\n]*)\1/g)) {
      if (!WHOLE_ID.test(m[2])) continue;
      const line = code.slice(code.lastIndexOf('\n', m.index) + 1, code.indexOf('\n', m.index) < 0 ? code.length : code.indexOf('\n', m.index));
      add(m[2], /^\s*([A-Za-z_]\w*)\s*=\s*['"]/.exec(line)?.[1] ?? null);
    }
    return out;
  }
  const sf = ts.createSourceFile(f.file, f.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (n: ts.Node): void => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && WHOLE_ID.test(n.text)) {
      let p = n.parent;
      while (p && (ts.isAsExpression(p) || ts.isParenthesizedExpression(p) || ts.isSatisfiesExpression(p))) p = p.parent;
      add(n.text, p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name.text : null);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Where each id is named: id → `file:line` list. */
export function namedIds(files: Source[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of files)
    for (const m of f.text.matchAll(ID)) {
      const at = `${f.file}:${lineAt(f.text, m.index)}`;
      out.set(m[0], [...(out.get(m[0]) ?? []), at]);
    }
  return out;
}

const word = (name: string) => new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);

/** Why the registry does not agree with the files: empty when it does. */
export function registryProblems(reg: Registry, files: Source[]): string[] {
  const out: string[] = [];
  const byFile = new Map(files.map((f) => [f.file, f]));
  const named = namedIds(files);
  const literal = new Map<string, Map<string, string | null>>(); // id → file → constant
  for (const f of files) if (f.text.includes('fae.')) for (const [id, c] of literalsOf(f)) literal.set(id, (literal.get(id) ?? new Map()).set(f.file, c));
  const rows = new Map<string, Format>();
  for (const r of reg.formats) {
    if (rows.has(r.id)) out.push(`${r.id}: two rows`);
    rows.set(r.id, r);
  }
  for (const [id, at] of [...named].sort(([a], [b]) => a.localeCompare(b)))
    if (!rows.has(id)) out.push(`${id} (named at ${at.join(', ')}) is not in ${REGISTRY}: add a row with its kind, owner, writers and readers`);
  for (const r of reg.formats) {
    const where = literal.get(r.id) ?? new Map<string, string | null>();
    if (!named.has(r.id)) {
      out.push(`${r.id} is in ${REGISTRY} but no file under src names it: remove the row`);
      continue;
    }
    if (!KINDS.includes(r.kind)) out.push(`${r.id}: kind "${r.kind}" is not one of ${KINDS.join(', ')}`);
    if (!where.size) {
      if (r.kind !== 'prose' || r.owner !== null) out.push(`${r.id}: no file holds it as a code literal (only ${named.get(r.id)!.join(', ')}): make the row kind "prose" with owner null and a note`);
      if (!r.note) out.push(`${r.id}: a prose row needs a note that says what the id stands for`);
    } else if (r.kind === 'prose' || r.owner === null) out.push(`${r.id}: ${[...where.keys()].join(', ')} hold(s) it as a code literal: give the row its owner and kind`);
    else if (!where.has(r.owner)) out.push(`${r.id}: owner ${r.owner} does not hold it as a code literal (${[...where.keys()].join(', ')} do)`);
    else if ((where.get(r.owner) ?? null) !== r.constant)
      out.push(`${r.id}: the owner declares it as ${where.get(r.owner) ? `constant ${where.get(r.owner)}` : 'no constant'}, the row says ${r.constant ? `constant ${r.constant}` : 'none'}`);
    // a TypeScript file names the format by the id or by any constant a TypeScript file declares for it
    const constants = [...where].filter(([f, c]) => c && f.endsWith('.ts')).map(([, c]) => c as string);
    for (const [role, list] of [
      ['writer', r.writers],
      ['reader', r.readers],
    ] as const)
      for (const file of list) {
        const f = byFile.get(file);
        if (!f) out.push(`${r.id}: ${role} ${file} is not a file under src`);
        else if (!f.text.includes(r.id) && !(file.endsWith('.ts') && constants.some((c) => word(c).test(f.text))))
          out.push(`${r.id}: ${role} ${file} names neither the id nor ${constants.length ? constants.join(' or ') : 'a constant of it'}`);
      }
    if ((r.kind === 'document' || r.kind === 'key') && !r.writers.length) out.push(`${r.id}: a ${r.kind} row names the files that write it`);
    if (r.kind === 'contract' && !r.readers.length) out.push(`${r.id}: a contract row names the files that check it`);
    const python = [...where.keys()].filter((f) => f.endsWith('.py'));
    const tsReader = r.readers.some((f) => f.endsWith('.ts'));
    if (python.length && !tsReader && !r.uncheckedByReader)
      out.push(`${r.id}: ${python.join(', ')} write(s) it and no TypeScript reader names it: list the reader, or say in uncheckedByReader why none checks it`);
    if (r.uncheckedByReader && (!python.length || tsReader))
      out.push(`${r.id}: uncheckedByReader is stale (${python.length ? 'a TypeScript reader is listed' : 'no Python file writes it'}): remove it`);
  }
  for (const c of reg.conventions) {
    const f = byFile.get(c.file);
    if (!f) out.push(`convention "${c.name}": ${c.file} is not a file under src`);
    else if (!f.text.includes(c.match)) out.push(`convention "${c.name}": ${c.file} no longer contains ${JSON.stringify(c.match)}: update the row`);
  }
  return out;
}

describe('data formats: the registry agrees with the source tree (W6)', () => {
  const reg = JSON.parse(fs.readFileSync(REGISTRY, 'utf8')) as Registry;
  const files = sourceFiles('src', ['.ts', '.py']);

  it(`every fae.*/<n> id under src is in ${REGISTRY} with its owner, writers and readers, and every row is current`, () => {
    expect(registryProblems(reg, files)).toEqual([]);
  });

  it('reads both languages: the Python-written ids and their TypeScript readers are found', () => {
    const python = reg.formats.filter((r) => r.owner?.endsWith('.py')).map((r) => r.id);
    expect(python.sort()).toEqual([
      'fae.character-detail.body-export/1',
      'fae.character-detail.head-export/1',
      'fae.deformation.c10-measure/1',
      'fae.deformation.rig-export/1',
      'fae.physics.dressed-poses/1',
    ]);
    expect(reg.formats.filter((r) => r.uncheckedByReader).map((r) => r.id)).toEqual(['fae.deformation.c10-measure/1']);
    expect(namedIds(files).size).toBe(reg.formats.length);
  });
});

describe('data formats: negative controls', () => {
  const row = (r: Partial<Format> & Pick<Format, 'id'>): Format => ({ kind: 'document', owner: 'src/a.ts', constant: null, writers: ['src/a.ts'], readers: [], what: 'x', ...r });
  const reg = (formats: Format[], conventions: Convention[] = []): Registry => ({ formats, conventions });
  const a = (text: string): Source => ({ file: 'src/a.ts', text });

  it('an id no row registers fails with where it is named; a row whose id is gone fails', () => {
    expect(registryProblems(reg([]), [a("// x\nexport const S = 'fae.x.y/1';")])).toEqual([
      `fae.x.y/1 (named at src/a.ts:2) is not in ${REGISTRY}: add a row with its kind, owner, writers and readers`,
    ]);
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', constant: 'S' })]), [a('')])).toEqual([`fae.x.y/1 is in ${REGISTRY} but no file under src names it: remove the row`]);
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', constant: 'S' })]), [a("export const S = 'fae.x.y/1';")])).toEqual([]);
  });

  it('the owner must hold the id as a code literal and declare the row constant; prose rows stay prose', () => {
    const files = [a("export const S = 'fae.x.y/1';"), { file: 'src/b.ts', text: "// fae.x.y/1\nconst t = 'see fae.x.y/1 here';" }];
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', owner: 'src/b.ts', constant: 'S' })]), files)[0]).toBe('fae.x.y/1: owner src/b.ts does not hold it as a code literal (src/a.ts do)');
    expect(registryProblems(reg([row({ id: 'fae.x.y/1' })]), files)).toEqual(['fae.x.y/1: the owner declares it as constant S, the row says none']);
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', constant: 'S', kind: 'prose' })]), files)[0]).toMatch(/hold\(s\) it as a code literal: give the row its owner and kind/);
    const prose = [{ file: 'src/b.ts', text: "// fae.x.y/1\nconst t = 'see fae.x.y/1 here';" }];
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', writers: [] })]), prose)[0]).toMatch(/no file holds it as a code literal \(only src\/b\.ts:1, src\/b\.ts:2\): make the row kind "prose"/);
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', kind: 'prose', owner: null, writers: [] })]), prose)).toEqual(['fae.x.y/1: a prose row needs a note that says what the id stands for']);
    expect(registryProblems(reg([row({ id: 'fae.x.y/1', kind: 'prose', owner: null, writers: [], note: 'n' })]), prose)).toEqual([]);
  });

  it('writers and readers must exist and name the id or the constant', () => {
    const files = [a("export const S = 'fae.x.y/1';"), { file: 'src/c.ts', text: 'write({ schema: S });' }, { file: 'src/d.ts', text: 'read(x);' }];
    const r = (more: Partial<Format>) => registryProblems(reg([row({ id: 'fae.x.y/1', constant: 'S', ...more })]), files);
    expect(r({ writers: ['src/c.ts'], readers: ['src/a.ts'] })).toEqual([]);
    expect(r({ readers: ['src/d.ts'] })).toEqual(['fae.x.y/1: reader src/d.ts names neither the id nor S']);
    expect(r({ readers: ['src/gone.ts'] })).toEqual(['fae.x.y/1: reader src/gone.ts is not a file under src']);
    expect(r({ writers: [] })).toEqual(['fae.x.y/1: a document row names the files that write it']);
    expect(r({ kind: 'contract', writers: [] })).toEqual(['fae.x.y/1: a contract row names the files that check it']);
    expect(r({ kind: 'bogus' as Format['kind'] })[0]).toMatch(/kind "bogus" is not one of/);
  });

  it('an id a Python file writes needs a TypeScript reader that names it, or a reason', () => {
    const py: Source = {
      file: 'src/w.py',
      text: ['"""Writes fae.p.q/1."""', "# 'fae.p.q/1' in a comment", "SCHEMA = 'fae.p.q/1'", "print('fae.p.r/1 inside a longer text')"].join('\n'),
    };
    const reader: Source = { file: 'src/r.ts', text: "if (x.schema !== 'fae.p.q/1') throw new Error();" };
    const pyRow = (more: Partial<Format>) => row({ id: 'fae.p.q/1', owner: 'src/w.py', constant: 'SCHEMA', writers: ['src/w.py'], ...more });
    const prose = row({ id: 'fae.p.r/1', kind: 'prose', owner: null, writers: [], note: 'n' });
    expect(registryProblems(reg([pyRow({}), prose]), [py, reader])).toEqual([
      'fae.p.q/1: src/w.py write(s) it and no TypeScript reader names it: list the reader, or say in uncheckedByReader why none checks it',
    ]);
    expect(registryProblems(reg([pyRow({ readers: ['src/r.ts'] }), prose]), [py, reader])).toEqual([]);
    expect(registryProblems(reg([pyRow({ uncheckedByReader: 'why' }), prose]), [py, reader])).toEqual([]);
    expect(registryProblems(reg([pyRow({ readers: ['src/r.ts'], uncheckedByReader: 'why' }), prose]), [py, reader])).toEqual([
      'fae.p.q/1: uncheckedByReader is stale (a TypeScript reader is listed): remove it',
    ]);
    // the docstring and the comment are not code, and neither is a string that only mentions the id
    expect([...literalsOf(py)]).toEqual([['fae.p.q/1', 'SCHEMA']]);
  });

  it('TypeScript literals: `as const`, a type, a property value; not a template with substitutions or a longer string', () => {
    const f = a(
      [
        "export const A = 'fae.a.b/1' as const;",
        "type T = { schema: 'fae.a.c/1' };",
        "const o = { schema: 'fae.a.d/2' };",
        'const s = `fae.a.e/1`;',
        "const m = 'about fae.a.f/1';",
        '// fae.a.g/1',
      ].join('\n'),
    );
    expect([...literalsOf(f)].sort()).toEqual([
      ['fae.a.b/1', 'A'],
      ['fae.a.c/1', null],
      ['fae.a.d/2', null],
      ['fae.a.e/1', 's'],
    ]);
  });

  it('a convention row whose file no longer matches fails', () => {
    const c = (match: string) => registryProblems(reg([], [{ name: 'state', file: 'src/a.ts', match, what: 'x' }]), [a('schema?: 2;')]);
    expect(c('schema?: 2;')).toEqual([]);
    expect(c('schema?: 3;')).toEqual(['convention "state": src/a.ts no longer contains "schema?: 3;": update the row']);
  });
});
