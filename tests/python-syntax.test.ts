import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLENDER_ROLES, blenderForRole } from '../src/engines/cycles/blender-env.js';

/**
 * Syntax check of every tracked Python file (Blender scripts, tools). It parses and compiles each file in memory
 * (no bytecode is written) and reports syntax errors with file and line. This is a syntax check, not a compatibility
 * guarantee: it does not import modules or run any code, so a call to an API that Blender's Python lacks still passes.
 *
 * Interpreter: the Python bundled with the Blender install pinned in config/blender.json (production role first, then
 * generation; both 5.0.1 with Python 3.11 today) when it is installed: the interpreter the scripts run in, so its
 * grammar is exact. Otherwise the system python3, with `ast.parse(..., feature_version=(3, 11))`. feature_version is
 * best-effort: it rejects some newer syntax (PEP 695 type aliases and parameter lists) but not all (PEP 701 f-strings
 * with nested quotes pass on 3.12+). The test prints which interpreter ran. Without any Python it is skipped.
 */
/** `<install dir>/<major.minor>/python/bin/python3.N` of the first role whose pinned Blender is installed */
function pinnedBlenderPython(): string | undefined {
  for (const role of BLENDER_ROLES) {
    const { dir, version } = blenderForRole(role);
    const bin = path.join(dir, version.split('.').slice(0, 2).join('.'), 'python', 'bin');
    const exe = existsSync(bin) ? readdirSync(bin).find((f) => /^python3\.\d+$/.test(f)) : undefined;
    if (exe) return path.join(bin, exe);
  }
  return undefined;
}
const BLENDER_PYTHON = pinnedBlenderPython();
const runs = (exe: string): boolean => spawnSync(exe, ['-I', '-c', 'import sys'], { encoding: 'utf8' }).status === 0;
const python = BLENDER_PYTHON && runs(BLENDER_PYTHON) ? BLENDER_PYTHON : runs('python3') ? 'python3' : undefined;

const CHECK = [
  'import ast, json, sys',
  'files = json.load(sys.stdin)',
  'failures = []',
  'for f in files:',
  '    try:',
  "        with open(f, 'rb') as h:",
  '            src = h.read()',
  '        ast.parse(src, filename=f, feature_version=(3, 11))',
  "        compile(src, f, 'exec', dont_inherit=True)",
  '    except SyntaxError as e:',
  "        failures.append({'file': f, 'line': e.lineno, 'error': e.msg})",
  '    except Exception as e:',
  "        failures.append({'file': f, 'line': None, 'error': repr(e)})",
  "print(json.dumps({'python': sys.version.split()[0], 'parsed': len(files), 'failures': failures}))",
].join('\n');

/** The Blender scripts share the modules of src/engines/cycles/blender. Parses every file (nothing is imported or run) and
 * reports each name that a file takes from such a module, by `from m import x` or `m.x`, and that the module lacks. */
const NAMES = [
  'import ast, json, os, sys',
  'files, shared = json.load(sys.stdin)',
  'trees = {f: ast.parse(open(f, "rb").read()) for f in files}',
  'def top(tree):',
  '    out = set()',
  '    def visit(body):',
  '        for n in body:',
  '            if isinstance(n, (ast.FunctionDef, ast.ClassDef)):',
  '                out.add(n.name)',
  '                continue',
  '            for x in ast.walk(n):',
  '                if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Store):',
  '                    out.add(x.id)',
  '                elif isinstance(x, (ast.FunctionDef, ast.ClassDef)):',
  '                    out.add(x.name)',
  '                elif isinstance(x, (ast.Import, ast.ImportFrom)):',
  "                    out.update((a.asname or a.name).split('.')[0] for a in x.names)",
  '    visit(tree.body)',
  '    return out',
  'has = {os.path.basename(f)[:-3]: top(trees[f]) for f in files if os.path.dirname(f) == shared}',
  'missing = []',
  'for f, tree in trees.items():',
  '    alias = {}',
  '    for n in ast.walk(tree):',
  '        if isinstance(n, ast.ImportFrom) and n.module in has:',
  "            missing += [[f, n.lineno, n.module + '.' + a.name] for a in n.names if a.name != '*' and a.name not in has[n.module]]",
  '        elif isinstance(n, ast.Import):',
  '            alias.update({a.asname or a.name: a.name for a in n.names if a.name in has})',
  '    for n in ast.walk(tree):',
  '        if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id in alias and n.attr not in has[alias[n.value.id]]:',
  "            missing.append([f, n.lineno, alias[n.value.id] + '.' + n.attr])",
  "print(json.dumps({'modules': len(has), 'missing': sorted(missing)}))",
].join('\n');

function missingNames(files: string[], shared: string): { modules: number; missing: [string, number, string][] } {
  const r = spawnSync(python!, ['-I', '-B', '-c', NAMES], { input: JSON.stringify([files, shared]), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python name check did not run: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const trackedPython = (): string[] =>
  execFileSync('git', ['ls-files', '-z', '*.py'], { encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && existsSync(f));

interface Result {
  python: string;
  parsed: number;
  failures: { file: string; line: number | null; error: string }[];
}

function check(files: string[]): Result {
  const r = spawnSync(python!, ['-I', '-B', '-c', CHECK], {
    input: JSON.stringify(files),
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (r.status !== 0) throw new Error(`python syntax check did not run: ${r.stderr}`);
  return JSON.parse(r.stdout) as Result;
}

/** writes the given sources to a fresh temporary directory and checks them */
function checkSources(sources: Record<string, string>): Result {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fae-pysyntax-'));
  try {
    const files = Object.entries(sources).map(([name, src]) => {
      const f = path.join(dir, name);
      writeFileSync(f, src);
      return f;
    });
    const r = check(files);
    return { ...r, failures: r.failures.map((x) => ({ ...x, file: path.basename(x.file) })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!python)('Python syntax check (syntax only, not a compatibility guarantee)', () => {
  it('every tracked .py file parses and compiles with the Python 3.11 grammar', () => {
    const files = trackedPython();
    expect(files.length).toBeGreaterThan(0);
    const r = check(files);
    console.info(`PYTHON-SYNTAX ${JSON.stringify({ interpreter: python, version: r.python, blenderPython: python === BLENDER_PYTHON, parsed: r.parsed, failures: r.failures.length })}`);
    expect(r.parsed).toBe(files.length);
    expect(r.failures).toEqual([]);
  });

  it('negative control: a syntax error and a compile-time error are reported with their lines', () => {
    const r = checkSources({ 'ok.py': 'def f(x):\n    return x\n', 'bad.py': 'x = 1\ndef f(:\n    pass\n', 'ret.py': 'x = 1\nreturn x\n' });
    expect(r.parsed).toBe(3);
    expect(r.failures).toEqual([
      { file: 'bad.py', line: 2, error: expect.any(String) },
      { file: 'ret.py', line: 2, error: expect.stringContaining('outside function') },
    ]);
  });

  it('negative control: syntax newer than Python 3.11 (PEP 695 type alias and type parameters) is reported', () => {
    const r = checkSources({ 'alias.py': 'type Vec = list[float]\n', 'generic.py': 'def first[T](xs: list[T]) -> T:\n    return xs[0]\n' });
    expect(r.failures.map((x) => x.file)).toEqual(['alias.py', 'generic.py']);
  });

  it.skipIf(python !== BLENDER_PYTHON)("with Blender's own Python 3.11, a PEP 701 f-string (nested quotes, 3.12+) is reported too", () => {
    const r = checkSources({ 'fstring.py': 'name = "a"\nx = f"{"-".join([name])}"\n' });
    expect(r.failures).toEqual([{ file: 'fstring.py', line: 2, error: expect.any(String) }]);
  });

  it('every name a script takes from a shared Blender module exists there (a script outside the engine runs only with Blender)', () => {
    const r = missingNames(trackedPython(), 'src/engines/cycles/blender');
    expect(r.modules).toBeGreaterThan(10);
    expect(r.missing).toEqual([]);
  });

  it('negative control: a name that a shared module lacks is reported, imported or read as an attribute', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fae-pynames-'));
    try {
      const at = (name: string, src: string) => (writeFileSync(path.join(dir, name), src), path.join(dir, name));
      const files = [at('lib.py', 'try:\n    import json as j\nexcept ImportError:\n    j = None\nA, B = 1, 2\ndef f():\n    inner = 1\n')];
      files.push(at('user.py', 'import lib as l\nfrom lib import f, gone\nprint(l.A, l.B, l.j, l.f, l.inner)\n'));
      expect(missingNames(files, dir).missing).toEqual([
        [files[1], 2, 'lib.gone'],
        [files[1], 3, 'lib.inner'],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
