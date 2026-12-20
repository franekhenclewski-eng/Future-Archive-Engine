/**
 * The boundaries of the character-detail engine (Stage III Part V, global stage 4), checked on the source, not assumed:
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
    // A Blender script reaches another engine's Python by putting that folder on sys.path and importing a module from
    // it. So every module these scripts import must be on an allowlist: the standard library and Blender modules they
    // use, and the character engine's vertex_labels.py, the one repository import (head_export.py's dominant_labels;
    // importing appearance_gen.py for it instead would load the body generator and, through it, the Cycles engine's
    // mh.py). A module that can load another by name or path (importlib, runpy, pkgutil, pydoc, addon_utils, …) is not
    // on it, and nor is any package path into an engine folder (`from cycles.blender import mh`). What loads code with
    // no import statement is refused outright: the builtins that run text or import by name, Blender's file and module
    // loaders, the import system's tables in sys, and a source the scan could misread (a coding other than UTF-8, a
    // non-ASCII identifier). A static scan of plain Python: it stops ordinary and accidental loads, not a script written
    // to hide one (a loader fetched with getattr from an object that holds one, say).
    const engines = 'src/engines';
    const others = new Set(
      fs
        .readdirSync(engines, { withFileTypes: true })
        .filter((e) => e.isDirectory() && path.join(engines, e.name) !== ROOT)
        .flatMap((e) => allFiles(path.join(engines, e.name)))
        .filter((f) => f.endsWith('.py'))
        .map((f) => path.basename(f, '.py')),
    );
    const allowed = new Set(['json', 'math', 'os', 're', 'sys', 'time', 'traceback', 'bpy', 'mathutils', 'numpy', 'vertex_labels']);
    const dir = path.join(ROOT, 'blender');
    // the source as Python reads its code: a byte-order mark dropped, line ends made \n (Python also ends a line at \r\n
    // or a lone \r), comments and string literals blanked (line breaks kept) but an f-string's replacement fields, which
    // are code, then lines continued by a backslash joined; so prose (`# note: import mh`, a docstring naming
    // __import__) is not read as code (Python 3.11's string syntax, Blender's: a 3.12 f-string may reuse its own quote
    // inside a replacement field)
    const blank = (t: string) => t.replace(/[^\n]/g, ' ');
    const code = (src: string) =>
      src
        .replace(/^﻿/, '')
        .replace(/\r\n?/g, '\n')
        .replace(/#[^\n]*|(\b[rRbBuUfF]{1,2})?("""|''')(?:\\[\s\S]|[\s\S])*?\2|(\b[rRbBuUfF]{1,2})?(["'])(?:\\[\s\S]|(?!\4)[^\\\n])*\4/g, (m: string, p1?: string, _q?: string, p3?: string) =>
          /f/i.test(p1 ?? p3 ?? '') ? m.replace(/\{\{|\}\}|\{[^{}\n]*\}|[^\n]/g, (t) => (t.length > 1 && t[0] === '{' && t[1] !== '{' ? t : blank(t))) : blank(m),
        )
        .replace(/\\\n/g, ' ');
    // modules named by import statements (at the start of a line, or after a `;` or a block header's `:` on it)
    const imported = (src: string) =>
      [...code(src).matchAll(/(?:^|[;:])[ \t\f]*(?:from[ \t\f]+(\S+)[ \t\f]+import\b|import[ \t\f]+([^;\n]+))/gm)].flatMap((m) =>
        m[1] ? [m[1]] : m[2]!.split(',').map((x) => x.trim().split(/[ \t\f]+/)[0]!),
      );
    // loading with no import statement: the builtins that import by name or run text (not a method such as
    // re.compile), Blender's script and module loaders, and the import system's tables in sys
    const loaders = new RegExp(
      String.raw`(?<![\w.])(?:__import__|__builtins__|exec|eval|compile)\b|\b(?:execfile|as_module|python_file_run|modules_from_path|load_scripts|exec_module|find_spec)\b|\bsys\s*\.\s*(?:modules|meta_path|path_hooks|path_importer_cache)\b`,
      'g',
    );
    const violations = (src: string) => {
      const c = code(src);
      const coding = src
        .replace(/^﻿/, '')
        .split(/\r\n?|\n/, 2)
        .map((l) => /^[ \t\f]*#.*?coding[:=][ \t]*([-\w.]+)/.exec(l)?.[1])
        .find(Boolean);
      return [
        ...imported(src)
          .filter((n) => !allowed.has(n.split('.')[0]!))
          .map((n) => `import ${n}`),
        ...[...c.matchAll(loaders)].map((m) => m[0].replace(/\s+/g, '')),
        ...(/[^\x00-\x7f]/.test(c) ? ['non-ASCII code'] : []),
        ...(coding && !/^utf[-_]?8$/i.test(coding) ? [`coding ${coding}`] : []),
      ];
    };
    // what the scan reads: statements in every form Python accepts, and nothing in comments, strings or prose
    expect(imported(`x = 1; import json\ntry: import os\nimport sys, \\\n    re as r\nfrom os.path import join\nimport\fmath\nfrom bpy \\\n  import data`)).toEqual([
      'json',
      'os',
      'sys',
      're',
      'os.path',
      'math',
      'bpy',
    ]);
    expect(imported(`x = 1  # note\rimport mh\n# header\r\nimport os\r\ns = 'a\\\r\nb'; import json; t = 'x'\r\n\fimport mh`)).toEqual(['mh', 'os', 'json', 'mh']);
    const prose = `# note: import mh; importlib.import_module('mh')\n'''Not __import__("mh"),\nnor exec(x): from cycles import mh.'''\nx = 'a: import mh'; z = "#"; import json\ntimings['eval'] = 1; MODE = 'exec'\np = re.compile('a'); e = obj.evaluated_get(dg); y = f"{x} {{exec}}"`;
    expect(imported(prose)).toEqual(['json']);
    expect(violations(prose)).toEqual([]);
    // each of these loads another module (or could) and is refused
    for (const [src, why] of [
      [`import mh`, 'import mh'],
      [`from cycles.blender import mh`, 'import cycles.blender'],
      [`import cycles.blender.mh as mh`, 'import cycles.blender.mh'],
      [`from blender import mh`, 'import blender'],
      [`from .mh import x`, 'import .mh'],
      [`from . import mh`, 'import .'],
      [`import importlib`, 'import importlib'],
      [`from importlib import import_module as im`, 'import importlib'],
      [`import runpy`, 'import runpy'],
      [`import pydoc`, 'import pydoc'],
      [`import addon_utils`, 'import addon_utils'],
      [`from mh \\\n    import VERSION`, 'import mh'],
      [`import\\\nmh`, 'import mh'],
      [`import\fmh`, 'import mh'],
      [`﻿import mh`, 'import mh'],
      [`m = __import__('cycles.blender', fromlist=['mh'])`, '__import__'],
      [`print(f"{__import__('mh').VERSION}")`, '__import__'],
      [`__builtins__.exec('import mh')`, '__builtins__'],
      [`exec(text)`, 'exec'],
      [`eval("__import__('mh')")`, 'eval'],
      [`c = compile(text, 'f', 'exec')`, 'compile'],
      [`bpy.utils.execfile(p)`, 'execfile'],
      [`bpy.data.texts.load(p).as_module()`, 'as_module'],
      [`bpy.ops.script.python_file_run(filepath=p)`, 'python_file_run'],
      [`bpy.utils.modules_from_path(d, set())`, 'modules_from_path'],
      [`bpy.utils.load_scripts()`, 'load_scripts'],
      [`spec.loader.exec_module(m)`, 'exec_module'],
      [`s = finder.find_spec('mh', [d])`, 'find_spec'],
      [`m = sys.modules['mh']`, 'sys.modules'],
      [`sys . meta_path.insert(0, f)`, 'sys.meta_path'],
      [`sys.path_hooks.append(h)`, 'sys.path_hooks'],
      [`sys.path_importer_cache.clear()`, 'sys.path_importer_cache'],
      [`v = ｍｈ.VERSION`, 'non-ASCII code'],
      [`# coding: utf-7\n# +AAo-import mh`, 'coding utf-7'],
    ])
      expect(violations(src!), src).toEqual([why]);
    expect(violations(`# -*- coding: utf-8 -*-\nimport json\nobj_eval = myexec(x)`)).toEqual([]);
    // the allowlist names no other engine's module but vertex_labels, and the scripts keep to it
    expect(others.has('appearance_gen') && others.has('mh') && others.has('vertex_labels')).toBe(true);
    expect([...allowed].filter((n) => others.has(n))).toEqual(['vertex_labels']);
    const scripts = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.py'))
      .sort();
    expect(scripts).toContain('head_export.py');
    const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
    expect(scripts.flatMap((f) => violations(read(f)).map((v) => `${f}: ${v}`))).toEqual([]);
    expect(
      scripts.flatMap((f) =>
        imported(read(f))
          .filter((n) => others.has(n.split('.')[0]!))
          .map((n) => `${f}: ${n}`),
      ),
    ).toEqual(['head_export.py: vertex_labels']);
    // and vertex_labels.py itself imports nothing, so importing it loads no more of the character engine
    const labels = fs.readFileSync('src/engines/character/generation/blender/vertex_labels.py', 'utf8');
    expect([...imported(labels), ...violations(labels)]).toEqual([]);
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
