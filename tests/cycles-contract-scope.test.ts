/**
 * render_contract.py keeps the shot's frame count in a local (`n = contract['frames']`) and only reads it again in the
 * full-shot frame loop (`range(n)`), after the character build and the set import. A later loop in the same function
 * that reused the name (`for n in notes.get('skipped', [])`, the set export notes) left a note string in it: every
 * full-shot render of a set with export notes stopped at its first frame with "TypeError: 'str' object cannot be
 * interpreted as an integer", while a partial render (`only` given) and a set without notes rendered. Python's own
 * parser checks that a name bound to the frame count is bound once in its scope. Skipped without a python3.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PY_DIR } from '../src/engines/cycles/index.js';

/** For every function scope (nested functions, lambdas, classes and comprehensions are their own scopes) that binds a
 * plain name to `contract['frames']`: the name and the lines of every binding of that name in the scope. */
const PY_SCOPE = `
import ast, json, sys
tree = ast.parse(sys.stdin.read())
SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
def own(node):
    for child in ast.iter_child_nodes(node):
        yield child
        if not isinstance(child, SCOPES):
            yield from own(child)
def frames(value):
    return (isinstance(value, ast.Subscript) and isinstance(value.value, ast.Name) and value.value.id == 'contract'
            and isinstance(value.slice, ast.Constant) and value.slice.value == 'frames')
out = []
for fn in ast.walk(tree):
    if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
        continue
    nodes = list(own(fn))
    for a in nodes:
        if isinstance(a, ast.Assign) and frames(a.value) and len(a.targets) == 1 and isinstance(a.targets[0], ast.Name):
            name = a.targets[0].id
            lines = sorted(x.lineno for x in nodes if isinstance(x, ast.Name) and x.id == name and isinstance(x.ctx, ast.Store))
            out.append({'function': fn.name, 'name': name, 'bindings': lines})
print(json.dumps(out))
`;
const PYTHON = spawnSync('python3', ['-I', '-c', 'import ast, json'], { encoding: 'utf8' }).status === 0 ? 'python3' : undefined;
type FrameCount = { function: string; name: string; bindings: number[] };
function frameCounts(source: string): FrameCount[] {
  const r = spawnSync(PYTHON!, ['-I', '-c', PY_SCOPE], { input: source, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python scope walk failed: ${r.stderr}`);
  return JSON.parse(r.stdout) as FrameCount[];
}

describe.skipIf(!PYTHON)('render_contract.py: the frame count is not rebound before the frame loop', () => {
  it('every name bound to contract["frames"] has that one binding in its scope', () => {
    const found = frameCounts(fs.readFileSync(path.join(PY_DIR, 'render_contract.py'), 'utf8'));
    expect(
      found.map((f) => f.function),
      'the scope walk found the frame count',
    ).toContain('main');
    for (const f of found) expect(f.bindings, `${f.function}(): '${f.name}' is bound again`).toHaveLength(1);
  });

  it('negative control: a loop variable of the same name in the same scope is reported, a comprehension is not', () => {
    const src = [
      'def main():',
      "    n = contract['frames']",
      '    print([n for n in notes])',
      '    def inner():',
      '        n = 3',
      '    for n in notes:',
      '        warn(n)',
      '    for f in range(n):',
      '        pass',
      '',
    ].join('\n');
    expect(frameCounts(src)).toEqual([{ function: 'main', name: 'n', bindings: [2, 6] }]);
    expect(frameCounts(src.replace('    for n in notes:\n        warn(n)\n', ''))).toEqual([{ function: 'main', name: 'n', bindings: [2] }]);
  });
});
