/**
 * The environment-variable registry agrees with the code (Stage III Part VI (global stage 4), X18;
 * docs/architecture/CROSS_STAGE_WEAKNESSES.md W8). Every `FAE_*` name the code reads (TypeScript and Python under src)
 * is in `ENV_VARS` (src/core/config.ts), or in one of this test's tables:
 *
 * - PENDING_REGISTRATION: read by the code, not registered yet (each row says why it waits). A row fails once
 *   `ENV_VARS` has the name: remove it then. Empty since WP11 registered the last seven names (H2, ADR-048).
 * - SET_BY_FAE: set by FAE for a child process (a Blender run, a CI step) or by hand for a Blender diagnostic, not by a
 *   user; with the file that sets it, or the document that tells a person how. docs/CONFIGURATION.md lists them "set
 *   by FAE, not by users": a name it does not list fails, unless `pendingDoc` marks it; `pendingDoc` fails once the
 *   document lists the name.
 *
 * What counts as a read: `<x>env.FAE_X`, `<x>env?.FAE_X`, `<x>env['FAE_X']` (not as an assignment target), a call of a
 * function whose name says env with a `'FAE_X'` argument (`envValue`, `envBin`, `envOn`), a `*_ENV = 'FAE_X'` constant,
 * an `env: 'FAE_X'` property (a manifest's activation); in Python `os.environ.get`, `os.getenv`, `os.environ[...]`
 * (not assigned) and `'FAE_X' in os.environ`. An object key `FAE_X:` and an assignment set a name. Stdout markers such
 * as `FAE_GEN_OK`, messages and comments are neither.
 */
import fs from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ENV_VARS } from '../src/core/config.js';
import { lineAt, pythonCode, sourceFiles, type Source } from './helpers/source-files.js';

export interface EnvUse {
  name: string;
  /** `file:line` */
  at: string;
  kind: 'read' | 'set';
}

const NAME = /^FAE_[A-Z0-9_]+$/;
const envLike = (e: ts.Expression) => /env$/i.test(ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '');
const nameOf = (n: ts.Node | undefined) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && NAME.test(n.text) ? n.text : undefined);

/** Is `n` written to (`x = …`, `x ??= …`, `delete x`) rather than read? */
function assigned(n: ts.Node): boolean {
  const p = n.parent;
  if (ts.isDeleteExpression(p)) return true;
  return ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
}

function tsUses(f: Source): EnvUse[] {
  const out: EnvUse[] = [];
  const sf = ts.createSourceFile(f.file, f.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const use = (name: string, n: ts.Node, kind: EnvUse['kind']) => out.push({ name, at: `${f.file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`, kind });
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && NAME.test(n.name.text) && envLike(n.expression)) use(n.name.text, n, assigned(n) ? 'set' : 'read');
    else if (ts.isElementAccessExpression(n) && nameOf(n.argumentExpression) && envLike(n.expression)) use(nameOf(n.argumentExpression)!, n, assigned(n) ? 'set' : 'read');
    else if (ts.isCallExpression(n) && /env/i.test(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ts.isIdentifier(n.expression) ? n.expression.text : '')) {
      for (const a of n.arguments) if (nameOf(a)) use(nameOf(a)!, a, 'read');
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && /ENV/.test(n.name.text) && nameOf(n.initializer)) use(nameOf(n.initializer)!, n, 'read');
    else if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === 'env' && nameOf(n.initializer)) use(nameOf(n.initializer)!, n, 'read');
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && ts.isObjectLiteralExpression(n.parent)) {
      const key = ts.isIdentifier(n.name) || ts.isStringLiteral(n.name) ? n.name.text : '';
      if (NAME.test(key)) use(key, n, 'set');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const PY_READS = [
  /os\.environ\.get\(\s*['"](FAE_[A-Z0-9_]+)['"]/g,
  /os\.getenv\(\s*['"](FAE_[A-Z0-9_]+)['"]/g,
  /os\.environ\[\s*['"](FAE_[A-Z0-9_]+)['"]\s*\](?!\s*=[^=])/g,
  /['"](FAE_[A-Z0-9_]+)['"]\s+in\s+os\.environ\b/g,
];
const PY_SETS = [/os\.environ\[\s*['"](FAE_[A-Z0-9_]+)['"]\s*\]\s*=[^=]/g, /['"](FAE_[A-Z0-9_]+)['"]\s*:/g];

function pyUses(f: Source): EnvUse[] {
  const code = pythonCode(f.text);
  const out: EnvUse[] = [];
  for (const [kind, res] of [
    ['read', PY_READS],
    ['set', PY_SETS],
  ] as const)
    for (const re of res) for (const m of code.matchAll(re)) out.push({ name: m[1], at: `${f.file}:${lineAt(code, m.index)}`, kind });
  return out;
}

/** Every read and set of a `FAE_*` name in the files. */
export function envUses(files: Source[]): EnvUse[] {
  return files.filter((f) => f.text.includes('FAE_')).flatMap((f) => (f.file.endsWith('.py') ? pyUses(f) : tsUses(f)));
}

export interface EnvTables {
  pending: Record<string, string>;
  setByFae: Record<string, { setBy: string | null; doc?: string; why: string; pendingDoc?: true }>;
  registeredUnread: Record<string, string>;
}

/** Read by the code and not yet in ENV_VARS, with why it waits. Empty: WP11 registered the last seven. */
const PENDING_REGISTRATION: Record<string, string> = {};

/** Set by FAE for a child process, or by a person for a Blender diagnostic; never a user setting. */
const SET_BY_FAE: EnvTables['setByFae'] = {
  FAE_POSE_FILE: { setBy: 'src/cli/parity.ts', why: 'the parity tool hands Blender the pose file of the frame it compares' },
  FAE_PARITY_PASSES: { setBy: 'src/cli/parity.ts', why: 'the parity tool asks render_contract.py for its comparison passes' },
  FAE_CYCLES_SPEC_MATERIALS: { setBy: 'src/cli/parity.ts', why: 'the parity tool asks render_contract.py for the spec materials' },
  FAE_CHAR_ITER: { setBy: null, doc: 'docs/character-visual/06-iteration-2.md', why: 'set by hand to rebuild costume iteration 1 for side-by-side sheets' },
  FAE_CYCLES_BAKE_ONLY: {
    setBy: null,
    doc: 'docs/engines/cycles.md',
    why: 'set by the Blender locomotion test and by hand for a foot-contact measurement: render_contract.py builds, keys and measures the feet without the set or a render',
  },
  FAE_GEN_EXPERIMENT: {
    setBy: null,
    doc: 'docs/character-system/C10_DEFORMATION_IMPROVEMENTS.md',
    why: "set by hand for a scratch body-generation experiment (an override of body_gen.py's settings)",
  },
  FAE_REPOSITORY_PRIVATE: {
    setBy: '.github/workflows/ci.yml',
    doc: 'docs/production/adr/ADR-041-delivery-transports.md',
    why: 'the delivery workflow tells the github-artifact transport whether the repository is private',
  },
};

/** In ENV_VARS and read by no code, with the reason. */
const REGISTERED_UNREAD: Record<string, string> = {
  FAE_TTS_APPROVED: 'external TTS providers are stubs that always refuse (src/engines/audio/tts/provider.ts); the name is reserved for the approval a person gives once one is implemented',
};

const CONFIGURATION = 'docs/CONFIGURATION.md';

/** Why the reads and the registry do not agree: empty when they do. `read(file)` gives a file's text, or undefined. */
export function envProblems(uses: EnvUse[], registered: string[], t: EnvTables, read: (file: string) => string | undefined): string[] {
  const out: string[] = [];
  const reg = new Set(registered);
  const reads = new Map<string, string[]>();
  for (const u of uses) if (u.kind === 'read') reads.set(u.name, [...(reads.get(u.name) ?? []), u.at]);
  for (const [name, at] of [...reads].sort(([a], [b]) => a.localeCompare(b)))
    if (!reg.has(name) && !(name in t.pending) && !(name in t.setByFae))
      out.push(
        `${name} is read (${at.join(', ')}) but is not in ENV_VARS (src/core/config.ts): register it there (WP11) with .env.example and ${CONFIGURATION}, or, if FAE sets it for a child process, add it to SET_BY_FAE with the file that sets it`,
      );
  for (const name of Object.keys(t.pending)) {
    if (reg.has(name)) out.push(`${name} is in ENV_VARS now: remove it from PENDING_REGISTRATION`);
    else if (!reads.has(name)) out.push(`${name} is in PENDING_REGISTRATION but no code reads it: remove the row`);
  }
  const configuration = read(CONFIGURATION) ?? '';
  for (const [name, s] of Object.entries(t.setByFae)) {
    if (reg.has(name)) out.push(`${name} is in ENV_VARS, so users set it: remove it from SET_BY_FAE`);
    if (!reads.has(name)) out.push(`${name} is in SET_BY_FAE but no code reads it: remove the row`);
    if (s.setBy !== null) {
      const text = read(s.setBy);
      const sets =
        s.setBy.endsWith('.ts') || s.setBy.endsWith('.py')
          ? uses.some((u) => u.kind === 'set' && u.name === name && u.at.startsWith(`${s.setBy}:`))
          : new RegExp(`\\b${name}\\s*[:=]`).test(text ?? '');
      if (!sets) out.push(`${name}: ${s.setBy} ${text === undefined ? 'does not exist' : 'does not set it'}`);
    } else if (!s.doc) out.push(`${name}: nothing in FAE sets it, so name the document that tells a person how (doc)`);
    if (s.doc && !(read(s.doc) ?? '').includes(name)) out.push(`${name}: ${s.doc} ${read(s.doc) === undefined ? 'does not exist' : 'does not mention it'}`);
    if (s.pendingDoc && configuration.includes(name)) out.push(`${name}: ${CONFIGURATION} lists it now: remove pendingDoc`);
    else if (!s.pendingDoc && !configuration.includes(name)) out.push(`${name}: ${CONFIGURATION} does not list it: add it under "Set by FAE, not by users" (or mark it pendingDoc until it does)`);
  }
  for (const name of registered)
    if (!reads.has(name) && !(name in t.registeredUnread)) out.push(`${name} is in ENV_VARS but no code reads it: remove it from ENV_VARS, or say why in REGISTERED_UNREAD`);
  for (const name of Object.keys(t.registeredUnread))
    if (!reg.has(name) || reads.has(name)) out.push(`${name}: REGISTERED_UNREAD is stale (${reads.has(name) ? 'code reads it' : 'not in ENV_VARS'}): remove the row`);
  return out;
}

const fileText = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);

describe('environment variables: every FAE_* name the code reads is registered (W8)', () => {
  const uses = envUses(sourceFiles('src', ['.ts', '.py']));
  const tables: EnvTables = { pending: PENDING_REGISTRATION, setByFae: SET_BY_FAE, registeredUnread: REGISTERED_UNREAD };

  it('every read is in ENV_VARS or in a table with its reason, and every table row is current', () => {
    expect(envProblems(uses, Object.keys(ENV_VARS), tables, fileText)).toEqual([]);
  });

  it('finds the reads of each form in the tree (TypeScript properties, helpers, run-mode names; Python)', () => {
    const at = (name: string) => uses.filter((u) => u.name === name && u.kind === 'read').map((u) => u.at.replace(/:\d+$/, ''));
    expect(at('FAE_MAKEHUMAN_DIR')).toEqual(expect.arrayContaining(['src/engines/character/system/generation-inputs.ts', 'src/engines/cycles/blender/mh.py']));
    expect(at('FAE_OUTPUT_DIR')).toContain('src/core/paths.ts');
    expect(at('FAE_FFMPEG')).toContain('src/lib/media/ffmpeg.ts');
    expect(at('FAE_MOTION')).toEqual(expect.arrayContaining(['src/engines/motion/modes.ts', 'src/engines/motion/manifest.ts']));
    expect(at('FAE_CHAR_ITER')).toEqual(['src/engines/cycles/blender/costume.py']);
    // stdout markers are not reads
    expect(uses.some((u) => /^FAE_(GEN_OK|FRAME|DONE|HARDWARE|QV)$/.test(u.name))).toBe(false);
  });
});

describe('environment variables: negative controls', () => {
  const ts1: Source = {
    file: 'src/a.ts',
    text: [
      'const a = process.env.FAE_A;',
      'const b = opts.env?.FAE_B;',
      "const c = env['FAE_C'];",
      "const d = envOn(env, 'FAE_D');",
      "export const X_MODE_ENV = 'FAE_E';",
      "const m = { activation: { env: 'FAE_F' } };",
      "console.log('FAE_GEN_OK'); // process.env.FAE_G",
      "throw new Error('set FAE_H=1');",
      "run({ env: { ...process.env, FAE_I: '1' } });",
      "process.env.FAE_J = 'x';",
      'delete process.env.FAE_K;',
      "const L = 'FAE_L';",
    ].join('\n'),
  };
  const py: Source = {
    file: 'src/b.py',
    text: [
      '"""os.environ.get(\'FAE_DOC\')"""',
      "a = os.environ.get('FAE_PA', '2')",
      'b = os.getenv("FAE_PB")',
      "c = os.environ['FAE_PC']",
      "if 'FAE_PD' in os.environ: pass",
      "os.environ['FAE_PE'] = cache",
      "if os.environ['FAE_PF'] == '1': pass",
      "print('FAE_GEN_OK')  # os.environ.get('FAE_PG')",
    ].join('\n'),
  };

  it('reads every form and only them; assignments and object keys are sets', () => {
    const u = envUses([ts1, py]);
    expect(u.filter((x) => x.kind === 'read').map((x) => `${x.name} ${x.at}`)).toEqual([
      'FAE_A src/a.ts:1',
      'FAE_B src/a.ts:2',
      'FAE_C src/a.ts:3',
      'FAE_D src/a.ts:4',
      'FAE_E src/a.ts:5',
      'FAE_F src/a.ts:6',
      'FAE_PA src/b.py:2',
      'FAE_PB src/b.py:3',
      'FAE_PC src/b.py:4',
      'FAE_PF src/b.py:7',
      'FAE_PD src/b.py:5',
    ]);
    expect(
      u
        .filter((x) => x.kind === 'set')
        .map((x) => x.name)
        .sort(),
    ).toEqual(['FAE_I', 'FAE_J', 'FAE_K', 'FAE_PE']);
  });

  const t = (more: Partial<EnvTables> = {}): EnvTables => ({ pending: {}, setByFae: {}, registeredUnread: {}, ...more });
  const r = (name: string, at = 'src/a.ts:1'): EnvUse => ({ name, at, kind: 'read' });
  const files: Record<string, string> = {
    'src/p.ts': "spawn({ FAE_CHILD: '1' });",
    'src/q.ts': "log('FAE_CHILD');",
    'notes/hand.md': 'set `FAE_HAND=1`',
    'ci.yml': 'FAE_CI: ${{ x }}',
    [CONFIGURATION]: 'FAE_LISTED FAE_CHILD FAE_CI',
  };
  const read = (f: string) => files[f];
  const uses = [...envUses([{ file: 'src/p.ts', text: files['src/p.ts'] }]), r('FAE_REG'), r('FAE_CHILD', 'src/c.py:3'), r('FAE_HAND'), r('FAE_CI'), r('FAE_WAIT')];
  const ok = t({
    pending: { FAE_WAIT: 'WP11' },
    setByFae: { FAE_CHILD: { setBy: 'src/p.ts', why: 'w' }, FAE_HAND: { setBy: null, doc: 'notes/hand.md', why: 'w', pendingDoc: true }, FAE_CI: { setBy: 'ci.yml', why: 'w' } },
  });

  it('accepts a consistent registry and tables', () => {
    expect(envProblems(uses, ['FAE_REG'], ok, read)).toEqual([]);
  });

  it('an unregistered read fails with where it is read and what to do', () => {
    expect(envProblems([...uses, r('FAE_NEW', 'src/x.ts:9')], ['FAE_REG'], ok, read)).toEqual([
      'FAE_NEW is read (src/x.ts:9) but is not in ENV_VARS (src/core/config.ts): register it there (WP11) with .env.example and docs/CONFIGURATION.md, or, if FAE sets it for a child process, add it to SET_BY_FAE with the file that sets it',
    ]);
  });

  it('a pending name leaves the table once registered; stale rows fail', () => {
    expect(envProblems(uses, ['FAE_REG', 'FAE_WAIT'], ok, read)).toEqual(['FAE_WAIT is in ENV_VARS now: remove it from PENDING_REGISTRATION']);
    expect(envProblems(uses, ['FAE_REG'], t({ ...ok, pending: { ...ok.pending, FAE_GONE: 'WP11' } }), read)).toEqual(['FAE_GONE is in PENDING_REGISTRATION but no code reads it: remove the row']);
    expect(envProblems(uses, ['FAE_REG', 'FAE_UNREAD'], ok, read)).toEqual(['FAE_UNREAD is in ENV_VARS but no code reads it: remove it from ENV_VARS, or say why in REGISTERED_UNREAD']);
    expect(envProblems(uses, ['FAE_REG', 'FAE_UNREAD'], t({ ...ok, registeredUnread: { FAE_UNREAD: 'why' } }), read)).toEqual([]);
    expect(envProblems(uses, ['FAE_REG'], t({ ...ok, registeredUnread: { FAE_REG: 'why' } }), read)).toEqual(['FAE_REG: REGISTERED_UNREAD is stale (code reads it): remove the row']);
  });

  it('a child-process name needs a file that sets it, or a document; pendingDoc goes once the configuration lists it', () => {
    const set = (s: EnvTables['setByFae'][string], name = 'FAE_CHILD') => envProblems(uses, ['FAE_REG'], t({ ...ok, setByFae: { ...ok.setByFae, [name]: s } }), read);
    expect(set({ setBy: 'src/q.ts', why: 'w' })).toEqual(['FAE_CHILD: src/q.ts does not set it']);
    expect(set({ setBy: 'src/gone.ts', why: 'w' })).toEqual(['FAE_CHILD: src/gone.ts does not exist']);
    expect(set({ setBy: 'ci.yml', why: 'w' })).toEqual(['FAE_CHILD: ci.yml does not set it']);
    expect(set({ setBy: null, why: 'w' })).toEqual(['FAE_CHILD: nothing in FAE sets it, so name the document that tells a person how (doc)']);
    expect(set({ setBy: null, doc: 'notes/none.md', why: 'w' })).toEqual(['FAE_CHILD: notes/none.md does not exist']);
    expect(set({ setBy: 'src/p.ts', why: 'w' }, 'FAE_LISTED')).toEqual(['FAE_LISTED is in SET_BY_FAE but no code reads it: remove the row', 'FAE_LISTED: src/p.ts does not set it']);
    expect(envProblems([...uses, r('FAE_LISTED')], ['FAE_REG'], t({ ...ok, setByFae: { ...ok.setByFae, FAE_LISTED: { setBy: null, doc: CONFIGURATION, why: 'w', pendingDoc: true } } }), read)).toEqual(
      ['FAE_LISTED: docs/CONFIGURATION.md lists it now: remove pendingDoc'],
    );
    expect(envProblems(uses, ['FAE_REG', 'FAE_CI'], ok, read)).toEqual(['FAE_CI is in ENV_VARS, so users set it: remove it from SET_BY_FAE']);
  });

  it('a child-process name the configuration document does not list fails unless pendingDoc marks it', () => {
    const unlisted = (f: string) => (f === CONFIGURATION ? 'FAE_LISTED FAE_CHILD' : read(f));
    expect(envProblems(uses, ['FAE_REG'], ok, unlisted)).toEqual(['FAE_CI: docs/CONFIGURATION.md does not list it: add it under "Set by FAE, not by users" (or mark it pendingDoc until it does)']);
    const marked = t({ ...ok, setByFae: { ...ok.setByFae, FAE_CI: { ...ok.setByFae.FAE_CI, pendingDoc: true } } });
    expect(envProblems(uses, ['FAE_REG'], marked, unlisted)).toEqual([]);
  });
});
