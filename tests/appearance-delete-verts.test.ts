/**
 * MakeHuman's `delete_verts` (the skin an item hides, kept as a render mask) index the base mesh, helper geometry
 * included: base.obj has 19158 vertices, the body (group `body`) is 0..13379 and the helpers follow it. The
 * code-scanning autofix merged in pull request 9 (894a9b9) bounded the list in appearance_gen.py main() by the body's
 * vertex count instead, so every item that lists a helper vertex (female_casualsuit01, female_elegantsuit01,
 * female_sportsuit01, male_casualsuit02, shoes01, shoes02, shoes06: every end-to-end outfit) stopped the dressing with
 * "delete_verts range 13662 - 13837 outside 0..13379". The bound is the base mesh the fitting indexes; helper vertices
 * are then left out of the mask by the body remap, as before the autofix, and an index outside the base mesh is still
 * refused.
 *
 * Everywhere with python3: appearance_gen.py imported with stand-ins for Blender's modules (the import builds
 * nothing); the bound is the expression main() itself passes, evaluated with a base mesh and a body of MakeHuman's
 * sizes, and read_delete_verts reads fittings with it (and without a bound, its default). With Blender (role
 * `generation`) and the MakeHuman assets: a body generated and dressed in shoes06 (heavy: 20 s on 4 vCPU, body
 * generation without views included).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRenderConfig } from '../src/core/config.js';
import { findBlender } from '../src/engines/cycles/index.js';
import { generateBody } from '../src/pipeline/body-generation.js';
import { dressBody, makehumanRoot } from '../src/pipeline/appearance.js';

const ROOT = path.join(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'src/engines/character/generation/blender');
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : undefined;
/** MakeHuman's base.obj (scripts/fetch-makehuman.sh): all vertices, and the body's (group `body`, 0..13379) */
const BASE_VERTICES = 19158;
const BODY_VERTICES = 13380;

const SCRIPT = `
import ast, json, os, sys, tempfile, types
def stand_in(name):
    m = types.ModuleType(name)
    m.__getattr__ = lambda attr: (lambda *a, **k: None)
    sys.modules[name] = m
for name in ('bpy', 'numpy', 'mathutils', 'mathutils.bvhtree', 'body_gen'):
    stand_in(name)
sys.path.insert(0, sys.argv[1])
import appearance_gen as ag
n_base, n_body = int(sys.argv[2]), int(sys.argv[3])
main = next(n for n in ast.parse(open(ag.__file__).read()).body if isinstance(n, ast.FunctionDef) and n.name == 'main')
def calls(name):
    return [c for c in ast.walk(main) if isinstance(c, ast.Call) and getattr(c.func, 'id', getattr(c.func, 'attr', None)) == name]
(read,), (fit,) = calls('read_delete_verts'), calls('fit_proxy')
expr = read.args[1] if len(read.args) > 1 else next(k.value for k in read.keywords if k.arg == 'max_index')
# main()'s names: the base mesh the fitting indexes (fit_proxy's first argument) and the body's own vertices
scope = {ast.unparse(fit.args[0]): [None] * n_base, 'P_body': [None] * n_body, 'len': len}
bound = eval(compile(ast.Expression(expr), 'main', 'eval'), {'__builtins__': {}}, scope)
def read_with(lines, max_index):
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, 'item.mhclo')
        with open(p, 'w') as f:
            f.write('name item\\ndelete_verts\\n' + lines + '\\n')
        try:
            dv = ag.read_delete_verts(p, max_index)
            return {'count': len(dv), 'max': max(dv)}
        except RuntimeError as e:
            return {'error': str(e).replace(p, 'item.mhclo')}
        except Exception as e:
            return {'crash': f'{type(e).__name__}: {e}'}
fittings = json.loads(sys.argv[4])
print(json.dumps({'expr': ast.unparse(expr), 'bound': bound, 'reads': {k: read_with(v, bound) for k, v in fittings.items()},
                  'unbounded': {k: read_with(v, None) for k, v in fittings.items()}}))
`;

const FITTINGS = {
  // shoes06's first helper range, its last vertex, and body vertices
  helpers: '0 - 2 13379\n13662 - 13837 19157',
  pastBase: '19158',
  rangePastBase: '19000 - 19158',
  reversed: '20 - 10',
};

type Read = { count?: number; max?: number; error?: string; crash?: string };
let ran: { expr: string; bound: number; reads: Record<keyof typeof FITTINGS, Read>; unbounded: Record<keyof typeof FITTINGS, Read> } | undefined;
const run = () => {
  if (ran) return ran;
  // -B: -I ignores PYTHONDONTWRITEBYTECODE, and the import would leave appearance_gen's bytecode in the source tree
  const r = spawnSync(python!, ['-I', '-B', '-c', SCRIPT, DIR, String(BASE_VERTICES), String(BODY_VERTICES), JSON.stringify(FITTINGS)], {
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).toBe(0);
  ran = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  return ran!;
};

describe.skipIf(!python)('appearance_gen.py main(): the delete_verts bound (regression from the pull request 9 autofix)', () => {
  it('is the vertex count of the base mesh the fitting indexes, helpers included, not the body’s', () => {
    const { expr, bound } = run();
    expect(bound, `main() bounds delete_verts with ${expr}`).toBe(BASE_VERTICES);
  });

  it('with it, a fitting that lists helper vertices is read, and an index outside the base mesh is still refused', () => {
    const { reads } = run();
    expect(reads.helpers).toEqual({ count: 3 + 1 + 176 + 1, max: 19157 });
    expect(reads.pastBase.error).toBe('item.mhclo: delete_verts index 19158 outside 0..19157');
    expect(reads.rangePastBase.error).toBe('item.mhclo: delete_verts range 19000 - 19158 outside 0..19157');
    expect(reads.reversed.error).toBe('item.mhclo: delete_verts range 20 - 10 outside 0..19157');
  });

  // Regression: without a bound (max_index=None, read_delete_verts' default) a reversed range raised a TypeError from
  // the message (None - 1) instead of the RuntimeError the bounded read raises. No caller passes None today.
  it('without a bound, reads every index and refuses a reversed range as the bounded read does', () => {
    const { unbounded } = run();
    expect(unbounded.helpers).toEqual({ count: 3 + 1 + 176 + 1, max: 19157 });
    expect(unbounded.pastBase).toEqual({ count: 1, max: 19158 });
    expect(unbounded.rangePastBase).toEqual({ count: 159, max: 19158 });
    expect(unbounded.reversed).toEqual({ error: 'item.mhclo: delete_verts range 20 - 10 is reversed' });
  });
});

const blender = findBlender(loadRenderConfig(), process.env, 'generation').install;
const SHOES06 = path.join(makehumanRoot(), 'proxies', 'clothes', 'shoes06', 'shoes06.mhclo');
const assets = fs.existsSync(path.join(makehumanRoot(), 'base.obj')) && fs.existsSync(SHOES06);

/** The distinct `delete_verts` of a fitting below `limit` (the body's vertices: what the render mask can hide). */
function deleteVertsBelow(file: string, limit: number): number {
  const out = new Set<number>();
  let on = false;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r\n?|\n/)) {
    const p = line.trim().split(/\s+/);
    if (!p[0] || p[0].startsWith('#')) continue;
    if (p[0] === 'delete_verts') on = true;
    else if (on && /^\d/.test(p[0])) {
      for (const m of line.matchAll(/(\d+)\s*-\s*(\d+)|(\d+)/g)) {
        const [a, b] = m[3] !== undefined ? [Number(m[3]), Number(m[3])] : [Number(m[1]), Number(m[2])];
        for (let i = a; i <= b; i++) if (i < limit) out.add(i);
      }
    } else on = false;
  }
  return out.size;
}

describe.skipIf(!blender || !assets)('dressing a generated body in an item whose delete_verts list helper vertices (Blender)', () => {
  it('shoes06 is dressed; its mask hides the body vertices it lists and skips the helpers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-delete-verts-'));
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/characters/e2e/e2e-01-standard.json'), 'utf8'));
      await generateBody(spec, { outDir: path.join(dir, 'body'), views: false, force: true });
      const r = await dressBody({ id: 'delete-verts-shoes06', items: ['shoes06'], poses: ['bind'], views: { enabled: false } }, path.join(dir, 'body'), {
        outDir: path.join(dir, 'dressed'),
        force: true,
      });
      expect(r.result.body.unchanged).toBe(true);
      // appearance.json reports, per item, how many body vertices its delete_verts mask hides
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'dressed', 'appearance.json'), 'utf8')) as { items: Record<string, { hidesSkinVertices: number }> };
      const hides = deleteVertsBelow(SHOES06, BODY_VERTICES);
      expect(hides).toBeGreaterThan(0);
      expect(written.items.shoes06!.hidesSkinVertices).toBe(hides);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 900_000);
});
