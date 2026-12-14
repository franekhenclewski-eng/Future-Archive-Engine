/**
 * The boundaries of the character-detail engine (Stage III Part V), checked on the source, not assumed:
 *
 * 1. H1 safe boundary (docs/deformation/TEMPORAL.md §9.4): the engine never consumes corrected or skinned body
 *    positions from the deformation engine. It may use the deformation engine's pure geometry utilities (triangle
 *    intersection, topology, the bone → body part map), nothing that deforms.
 * 2. No renderer integration (Part VI): it imports neither the render runtime nor the Cycles engine, and neither of
 *    them reaches it (the reverse direction, followed through relative imports).
 * 3. Opt-in: disabled by default, never in a protected production, never in production while no stage is wired.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { manifest } from '../src/engines/character-detail/manifest.js';
import { PRODUCTION_STAGES_USE_CHARACTER_DETAIL, resolveDetailMode } from '../src/engines/character-detail/modes.js';

const ROOT = 'src/engines/character-detail';

function sources(dir = ROOT): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

interface Import {
  file: string;
  from: string;
  names: string[];
  typeOnly: boolean;
}

/** Every static and dynamic import of a source file, with the names it binds (`a as b` → `a`). */
export function importsOf(file: string, text: string): Import[] {
  const out: Import[] = [];
  for (const m of text.matchAll(/(import|export)\s+(type\s+)?(\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)?\s*(?:,\s*(\{[^}]*\}))?\s*from\s+['"]([^'"]+)['"]/g)) {
    const names = [m[3] ?? '', m[4] ?? '']
      .join(',')
      .replace(/[{}]/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.replace(/^type\s+/, '').split(/\s+as\s+/)[0]);
    out.push({ file, from: m[5], names, typeOnly: Boolean(m[2]) });
  }
  for (const m of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ file, from: m[1], names: ['*'], typeOnly: false });
  // a side-effect import (`import './x.js';`) binds nothing but still loads the module
  for (const m of text.matchAll(/(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]/g)) out.push({ file, from: m[1], names: ['*'], typeOnly: false });
  return out;
}

/** The deformation engine's exports the detail engine may use: geometry utilities that move nothing. */
const DEFORMATION_ALLOWED = new Set(['selfIntersectingPairs', 'trianglesIntersect', 'meshTopology', 'partOfBone', 'BODY_PARTS', 'BodyPart', 'MeshTopology']);

/** The renderer engines that must not reach the detail engine (Part VI wires a renderer, not this part). */
const RENDERER_ROOTS = ['src/engines/render', 'src/engines/cycles'];

/** Every file under a directory, any extension. */
function allFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** The TypeScript file a relative import specifier loads ('./x.js' → './x.ts', './x' → './x.ts', a folder → its index.ts). */
function resolveTs(importer: string, spec: string): string | undefined {
  const p = path.join(path.dirname(importer), spec);
  for (const c of [p.replace(/\.js$/, '.ts'), `${p}.ts`, path.join(p, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return undefined;
}

describe('character-detail boundaries', () => {
  const all = sources().flatMap((f) => importsOf(f, fs.readFileSync(f, 'utf8')));

  it('the import parser sees named, renamed, type-only, namespace, dynamic and side-effect imports', () => {
    const got = importsOf(
      'x.ts',
      "import { a, b as c, type D } from '../x.js';\nimport type { E } from './e.js';\nimport * as ns from './n.js';\nexport * from './r.js';\nconst m = await import('./d.js');\nimport './s.js';",
    );
    expect(got.map((i) => [i.from, i.names, i.typeOnly])).toEqual([
      ['../x.js', ['a', 'b', 'D'], false],
      ['./e.js', ['E'], true],
      ['./n.js', ['*'], false],
      ['./r.js', ['*'], false],
      ['./d.js', ['*'], false],
      ['./s.js', ['*'], false],
    ]);
  });

  it('uses no deforming function of the deformation engine (H1 safe boundary)', () => {
    // Limits of this check: it reads the direct imports of the engine's own .ts files and matches a specifier that
    // contains "deformation". It does not follow imports transitively, so a deforming function re-exported by another
    // module the engine imports (the character, motion or physics entries) would not be seen; at cbfff51 none of those
    // entries re-exports anything from the deformation engine (checked by grep, not by this test). The Blender scripts
    // under blender/ are not parsed here (they read exported files; their one import of another engine's module, the
    // character engine's vertex_labels.py, is checked below and deforms nothing).
    const bad = all.filter((i) => /deformation/.test(i.from) && !i.typeOnly).flatMap((i) => i.names.filter((n) => !DEFORMATION_ALLOWED.has(n)).map((n) => `${i.file}: ${n} from ${i.from}`));
    expect(bad).toEqual([]);
  });

  it('does not reach into the render runtime or the Cycles engine (renderer integration is Part VI)', () => {
    const bad = all.filter((i) => /(^|\/)(render|cycles)(\/|$)/.test(i.from)).map((i) => `${i.file}: ${i.from}`);
    expect(bad).toEqual([]);
  });

  it('its Blender scripts load no module of another engine but the character engine’s vertex_labels.py', () => {
    // A Blender script reaches another engine's Python by putting that folder on sys.path and importing a module by
    // name, in an import statement or at run time (importlib, __import__, runpy); any other use of a loader (one called
    // with a name it holds in a variable, or kept under another name; a file path; text run as code; another module's
    // namespace) is refused outright. The one such import is head_export.py's dominant_labels (vertex_labels.py imports
    // nothing); importing appearance_gen.py for it instead would load the body generator and, through it, the Cycles
    // engine's mh.py. A static scan of plain Python: it stops ordinary and accidental loads, not a script written to hide
    // one (getattr with a computed name on a module, say).
    const engines = 'src/engines';
    const others = new Set(
      fs
        .readdirSync(engines, { withFileTypes: true })
        .filter((e) => e.isDirectory() && path.join(engines, e.name) !== ROOT)
        .flatMap((e) => allFiles(path.join(engines, e.name)))
        .filter((f) => f.endsWith('.py'))
        .map((f) => path.basename(f, '.py')),
    );
    const dir = path.join(ROOT, 'blender');
    // the source as the scans read it: its line ends made \n (Python also ends a line at \r\n or a lone \r), comments
    // blanked, and every string literal blanked but a plain module name ('mh', "a.b") that a loader may be called with,
    // line breaks kept; so prose (`# note: import mh`, a docstring naming import_module('mh')) is not read as code
    // (Python 3.11's string syntax, Blender's: a 3.12 f-string may reuse its own quote inside a replacement field)
    const code = (src: string) =>
      src.replace(/\r\n?/g, '\n').replace(/#[^\n]*|("""|''')(?:\\[\s\S]|[\s\S])*?\1|(["'])(?:\\[\s\S]|(?!\2)[^\\\n])*\2/g, (m) => (/^(["'])[\w.]+\1$/.test(m) ? m : m.replace(/[^\n]/g, ' ')));
    // loaders that take a module's name: read when called with a literal one, refused in any other use
    const named = 'import_module|__import__|run_module';
    // loaders this scan cannot name a module for: from a file or a spec (wherever they are reached from), text run as
    // code (the builtins, not a method such as re.compile), and modules through which any of them can be reached
    const unnamed = String.raw`\b(?:run_path|spec_from_file_location|spec_from_loader|module_from_spec|SourceFileLoader|SourcelessFileLoader|load_source|load_module|load_compiled)\b|(?<![\w.])(?:exec|eval|compile|builtins|imp|pkgutil|zipimport)\b|\bgetattr\(\s*(?:importlib|runpy)\b`;
    // import statements (at the start of a line, or after a `;` or a block header's `:` on it; a backslash continues
    // the list on the next line), and modules loaded at run time by a literal name
    const imported = (src: string) =>
      [
        ...[...code(src).matchAll(/(?:^|[;:])[ \t\f]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+((?:[\w., \t]|\\\r?\n)+))/gm)].flatMap((m) =>
          m[1]
            ? [m[1]]
            : m[2]!
                .replace(/\\\r?\n/g, ' ')
                .split(',')
                .map((x) => x.trim().split(/\s+/)[0]!),
        ),
        ...[...code(src).matchAll(new RegExp(String.raw`\b(?:${named})\(\s*['"]([\w.]+)['"]`, 'g'))].map((m) => m[1]!),
      ].map((n) => n.split('.')[0]!);
    // loading this scan cannot follow: a named loader not called with a literal name, an unnamed one, or an import
    // relative to a package
    const opaque = (src: string) => [...code(src).matchAll(new RegExp(String.raw`\b(?:${named})\b(?!\(\s*['"][\w.]+['"])|${unnamed}|(?:^|[;:])[ \t\f]*from[ \t]+\.`, 'gm'))].map((m) => m[0].trim());
    expect(imported(`importlib.import_module('mh')\nm = __import__("appearance_gen.x")\nrunpy.run_module('mh')`)).toEqual(['mh', 'appearance_gen', 'mh']);
    expect(imported(`x = 1; import appearance_gen\ntry: import mh\nimport os, \\\n    mh\nfrom mh.sub import y`)).toEqual(['appearance_gen', 'mh', 'os', 'mh', 'mh']);
    expect(opaque(`importlib.import_module(name)\nrunpy.run_path(p)\nimportlib.util.spec_from_file_location('m', p)\nexec(code)\nfrom .mh import x`)).toHaveLength(5);
    expect(opaque(`importlib.import_module('mh')`)).toEqual([]);
    // a comment or a string is not code; a `#` in a string starts no comment
    expect(imported(`# note: import mh\nx = 'a: import mh'\ny = """\nimport mh\n"""  # end: import mh\nimport os  # then: from mh import x\nz = "#"; import appearance_gen`)).toEqual([
      'os',
      'appearance_gen',
    ]);
    // a line ended by a lone \r or by \r\n (also inside a string continued by a backslash), and one indented by a form feed
    expect(imported(`x = 1  # note\rimport mh\n# header\r\nimport os\r\ns = 'a\\\r\nb'; import appearance_gen; t = 'x'\r\n\fimport mh`)).toEqual(['mh', 'os', 'appearance_gen', 'mh']);
    expect(opaque(`# see: from .mh import x\ns = 'from .mh import x'`)).toEqual([]);
    // a loader named in prose loads nothing; one kept under another name, reached through a namespace or fed text does
    const prose = `# importlib.import_module('mh') is not used here\n'''Not __import__("mh"), nor exec(x).'''\np = re.compile('a')`;
    expect([...imported(prose), ...opaque(prose)]).toEqual([]);
    for (const hidden of [
      `loader = importlib.import_module\nm = loader('mh')`,
      `from importlib import import_module as im\nm = im('mh')`,
      `f = getattr(importlib, name)`,
      `m = builtins.__import__`,
      `eval("__import__('mh')")`,
      `spec = importlib.util.spec_from_loader('mh', loader)`,
      `import imp\nimp.load_source('mh', p)`,
    ])
      expect(opaque(hidden), hidden).not.toEqual([]);
    const scripts = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.py'))
      .sort();
    const found = scripts.flatMap((f) => {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      return [
        ...imported(src)
          .filter((n) => others.has(n))
          .map((n) => `${f}: ${n}`),
        ...opaque(src).map((call) => `${f}: ${call}`),
      ];
    });
    expect(scripts).toContain('head_export.py');
    expect(others.has('appearance_gen') && others.has('mh')).toBe(true);
    expect(found).toEqual(['head_export.py: vertex_labels']);
    // and vertex_labels.py itself imports nothing, so importing it loads no more of the character engine
    const labels = fs.readFileSync('src/engines/character/generation/blender/vertex_labels.py', 'utf8');
    expect([...imported(labels), ...opaque(labels)]).toEqual([]);
  });

  it('is not reached from the render runtime or the Cycles engine (the reverse direction)', () => {
    // Every relative value import (static, `export … from`, dynamic; `import type` is erased and skipped) of the
    // TypeScript files under the renderer roots, followed transitively; the Python and HTML files there must not name
    // the engine at all. Bare specifiers (packages, node:) are not followed.
    const starts = RENDERER_ROOTS.flatMap((d) => sources(d));
    const importedBy = new Map<string, string>();
    const queue: [string, string][] = starts.map((f) => [f, '']);
    while (queue.length) {
      const [file, by] = queue.shift()!;
      if (importedBy.has(file)) continue;
      importedBy.set(file, by);
      for (const i of importsOf(file, fs.readFileSync(file, 'utf8'))) {
        if (i.typeOnly || !i.from.startsWith('.')) continue;
        const target = resolveTs(file, i.from);
        if (target) queue.push([target, file]);
      }
    }
    const chain = (f: string): string => (importedBy.get(f) ? `${chain(importedBy.get(f)!)} → ${f}` : f);
    const reached = [...importedBy.keys()].filter((f) => f.startsWith(ROOT + path.sep)).map(chain);
    const named = RENDERER_ROOTS.flatMap((d) => allFiles(d)).filter((f) => /\.(py|html)$/.test(f) && /character[-_]detail/.test(fs.readFileSync(f, 'utf8')));
    expect(starts.length).toBeGreaterThan(40);
    expect(importedBy.size).toBeGreaterThan(starts.length);
    expect(reached).toEqual([]);
    expect(named).toEqual([]);
  });

  it('is opt-in: optional, disabled by default, refused in protected productions and in production', () => {
    expect(manifest.required).toBe(false);
    expect(PRODUCTION_STAGES_USE_CHARACTER_DETAIL).toBe(false);
    expect(resolveDetailMode({ env: {} })).toMatchObject({ mode: 'disabled', runs: false, feedsRenderer: false });
    expect(resolveDetailMode({ env: {}, requested: 'validation' })).toMatchObject({ runs: true, feedsRenderer: false });
    for (const id of PROTECTED_PRODUCTIONS) expect(() => resolveDetailMode({ env: {}, requested: 'preview', projectId: id })).toThrow(/protected production/);
    expect(() => resolveDetailMode({ env: { FAE_CHARACTER_DETAIL: 'production-opt-in' } })).toThrow(/environment/);
    expect(() => resolveDetailMode({ env: {}, requested: 'production-opt-in', projectId: 'some-film', projectOptIn: true })).toThrow(/Part VI/);
    expect(() => resolveDetailMode({ env: {}, requested: 'everything' })).toThrow(/unknown mode/);
  });
});
