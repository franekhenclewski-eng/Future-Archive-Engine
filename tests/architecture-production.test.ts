/**
 * What a production reaches (Stage III Part VI (global stage 4), package X18; docs/architecture/CROSS_STAGE_WEAKNESSES.md
 * W3, W4, W11). Every rule reads the source tree when it runs and is a pure function over it, so each has a negative
 * control on a synthetic tree:
 *
 * 1. Production closure. From `fae` (src/cli/main.ts) and every command module it discovers (src/cli/command.ts
 *    `commandFiles`), value imports and literal dynamic imports are followed; type-only imports are not (the compiler
 *    erases them). Of each engine whose manifest says no production consumes it (activation `run-mode` with
 *    `production: false`, ADR-048), only its `manifest.ts` is reached, except for the dynamic imports declared in
 *    DYNAMIC_EXCEPTIONS. A module a production may load (the closure and the command modules) reads no test fixture
 *    but those declared in TEST_DATA_READS.
 * 2. Pipeline roles. Every module of src/pipeline is a `run` module (a production loads it), a `command` module (behind
 *    a command or tool, or a production module not wired into a run yet: a production may load it or not) or a
 *    `harness` (a validation harness: no production loads it). An unclassified module fails. A run module must be
 *    loaded by a value or dynamic import; only a module of types (the compiler emits no code for it) classified by its
 *    folder, such as transports/types.ts, may be reached through type-only imports alone.
 * 3. Python edges. Blender scripts reach other engines' folders through sys.path and module names, which the TypeScript
 *    architecture test (tests/architecture.test.ts) cannot see. Every such edge, with the modules it carries, is
 *    declared in PYTHON_EDGES.
 * 4. Content keys. A new key uses the encoding ADR-049 prescribes, `hashOf('stable-strict', …)`. The modules in
 *    RECORDED_KEYS had keys in one of the two lenient encodings before that rule and must keep their bytes; no other
 *    module calls those encodings (W19).
 *
 * The engine-specific word checks stay where they are (tests/physics-garment-pipeline.test.ts,
 * tests/deformation-engine.test.ts, tests/character-detail-boundary.test.ts); this file is the general rule.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { EngineManifest } from '../src/core/engine.js';
import { commandFiles } from '../src/cli/command.js';
import { ENGINES } from '../src/pipeline/engines.js';
import { pythonCode, sourceFiles, type Source } from './helpers/source-files.js';
import { chainTo, closure, sourceGraph, type Edge } from './helpers/source-graph.js';

const N = (p: string) => path.normalize(p);
type Graph = Record<string, Edge[]>;

/** The entries of a production process: `fae` and the command modules it loads (not the `_` helpers). */
const productionEntries = (): string[] => [N('src/cli/main.ts'), ...commandFiles(N('src/cli/commands'))];

/* ------------------------------------------------------------------------------------------- 1. production closure */

/**
 * A dynamic import a production may contain into an engine no production consumes, because the engine is loaded only
 * after its run-mode gate. Exactly the edge named: the same file importing the engine statically is not covered.
 */
const DYNAMIC_EXCEPTIONS: Array<{ from: string; to: string; why: string }> = [
  {
    from: N('src/pipeline/character-plan.ts'),
    to: N('src/engines/character-detail/index.ts'),
    why: 'X13: the character plan loads the character-detail engine by import() only after the FAE_CHARACTER_DETAIL gate; disabled (the default and the only mode ARCHIVE 001–003 accept) never loads it (tests/character-plan.test.ts)',
  },
];

const declaredDynamic = (exceptions: typeof DYNAMIC_EXCEPTIONS) => (from: string, to: string, e: Edge) => e.dynamic && exceptions.some((x) => x.from === from && x.to === to);

/** The engines no production consumes, read from the manifests' activation (ADR-048). */
function notConsumed(engines: Pick<EngineManifest, 'id' | 'entry' | 'activation'>[]): Array<{ id: string; dir: string; manifest: string }> {
  return engines
    .filter((m) => m.activation.switch === 'run-mode' && !m.activation.production)
    .map((m) => ({ id: m.id, dir: path.dirname(N(m.entry)) + path.sep, manifest: path.join(path.dirname(N(m.entry)), 'manifest.ts') }));
}

/** Files of an engine no production consumes that a production loads, with the import chain that loads each. */
function closureViolations(graph: Graph, entries: string[], engines: Pick<EngineManifest, 'id' | 'entry' | 'activation'>[], exceptions = DYNAMIC_EXCEPTIONS): string[] {
  const c = closure(graph, entries, { followDynamic: true, skip: declaredDynamic(exceptions) });
  const out: string[] = [];
  for (const e of notConsumed(engines))
    for (const f of [...c.files].sort()) if (f.startsWith(e.dir) && f !== e.manifest) out.push(`${f} (engine "${e.id}", which no production consumes) is loaded: ${chainTo(c, f)}`);
  return out;
}

/**
 * Test fixtures that a module a production may load reads at run time (a path under tests/fixtures/ in one string
 * literal or in consecutive literal arguments of a call such as path.join; a test file named as evidence, such as QC
 * coverage's `tests/look.test.ts`, is not data). A production reads its data from the spec, config/ or assets/; each
 * fixture it reads is declared here.
 */
const TEST_DATA_READS: Array<{ file: string; path: string; why: string }> = [
  {
    file: N('src/pipeline/character-plan.ts'),
    path: 'tests/fixtures/motion/makehuman-rig.json',
    why: 'X13: REFERENCE_RIG, the CC0 MakeHuman default skeleton rebuilt for body e2e-01-standard that the character-detail body proxies were measured on (tests/fixtures/motion/README.md); src/cli/motion.ts and src/cli/detail-bench.ts read it too. Moving it out of tests/ is open (X18 record)',
  },
];

/**
 * The paths under tests/fixtures/ that TypeScript string literals (not comments) of the files name, with where: one
 * literal (`'tests/fixtures/motion/x.json'`), or consecutive literal arguments of a call
 * (`path.join(paths.root, 'tests', 'fixtures', 'motion', file)` names `tests/fixtures/motion`).
 */
function testDataReads(files: Source[]): Array<{ file: string; path: string; at: string }> {
  const out: Array<{ file: string; path: string; at: string }> = [];
  const literal = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
  for (const f of files) {
    if (!/\btests\b/.test(f.text) || !/\bfixtures\b/.test(f.text)) continue;
    const sf = ts.createSourceFile(f.file, f.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const push = (p: string, n: ts.Node) => out.push({ file: N(f.file), path: p, at: `${f.file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}` });
    const visit = (n: ts.Node): void => {
      if (literal(n) && /^tests\/fixtures\//.test(n.text)) push(n.text, n);
      else if (ts.isCallExpression(n))
        for (let i = 0; i < n.arguments.length; i++) {
          const run: string[] = [];
          for (let j = i; j < n.arguments.length; j++) {
            const a = n.arguments[j];
            if (!literal(a)) break;
            run.push(a.text);
          }
          // a run whose first literal is a whole tests/fixtures/ path is that literal's read (above)
          const joined = path.posix.normalize(run.join('/'));
          if (run.length && !/^tests\/fixtures\//.test(run[0]) && /^tests\/fixtures(\/|$)/.test(joined)) push(joined.replace(/\/$/, ''), n.arguments[i]);
        }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

/**
 * Reads of tests/ that are not declared, and declarations that no longer hold. `scope` holds the modules a production
 * may load (without it, every file of `found`); `found` also holds the reads of the declared files outside the scope,
 * so that a stale row says which fact changed: the file stopped reading the fixture, or no production loads it.
 */
function testDataViolations(found: Array<{ file: string; path: string; at: string }>, declared = TEST_DATA_READS, scope?: Set<string>): string[] {
  const inScope = (file: string) => !scope || scope.has(file);
  const out: string[] = [];
  for (const r of found)
    if (inScope(r.file) && !declared.some((d) => d.file === r.file && d.path === r.path))
      out.push(`${r.at} reads ${r.path}, and a production may load ${r.file}: move the data out of tests/fixtures/ (config/ or assets/ with its licence) or declare it in TEST_DATA_READS with why`);
  for (const d of declared) {
    const reads = found.some((r) => r.file === d.file && r.path === d.path);
    if (reads && !inScope(d.file)) out.push(`${d.file} still reads ${d.path}, but no production loads it any more: wire it back into the run, or remove it from TEST_DATA_READS`);
    else if (!reads) out.push(`${d.file} no longer reads ${d.path}${inScope(d.file) ? '' : ', and no production loads it'}: remove it from TEST_DATA_READS`);
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- 2. pipeline roles */

type Role = 'run' | 'command' | 'harness';

/** Folders of src/pipeline whose modules all have one role: a new module there is classified by its folder. */
const FOLDER_ROLES: Record<string, Role> = { stages: 'run', 'render-backends': 'run', transports: 'run' };

/** The modules directly in src/pipeline that a production run loads. */
const RUN = [
  'artifact-index',
  'backends',
  'body-generation',
  'cache',
  'catalogue',
  'character-plan',
  'character-production',
  'character-qc',
  'clean',
  'continuity',
  'deliver',
  'derive',
  'dir-lock',
  'draft-history',
  'engines',
  'estimate',
  'evidence',
  'exposure',
  'framing',
  'generated-bodies',
  'identity',
  'identity-models',
  'jobs',
  'journal',
  'lifecycle',
  'makehuman',
  'policy',
  'preflight',
  'production',
  'production-plan',
  'queue',
  'reference-measurements',
  'render-config',
  'resources',
  'run-context',
  'run-signals',
  'runner',
  'scheduler',
  'shot-qc',
  'shot-render',
  'staging',
  'state',
];

/** Modules a production may load or not: behind a command or tool, or a production module a run does not call yet. */
const COMMAND: Record<string, string> = {
  'renderer-comparison': 'the renderer comparison suite of src/cli/renderer-compare.ts, bench-render and parity (X3)',
  'visual-evidence': 'the visual evidence register of src/cli/visual-evidence.ts (X6)',
};

/** Validation harnesses: no production loads them. */
const HARNESS: Record<string, string> = {
  appearance: 'the experimental appearance runner (its header: nothing here is reachable from a production)',
  'appearance-compare': 'Cycles against Three.js appearance comparison (internal Stage 2 Part IV, global stage 3)',
  'bench-meta': 'reproducibility metadata of benchmark and reference runs (the bench and parity tools)',
  'character-e2e': 'the character end-to-end run (internal Stage 2 Part III, global stage 3)',
  exchange: 'the exchange round-trip test runner (internal Stage 2 Part III, global stage 3)',
  'grasp-render': 'grasp visualization in both renderers (internal Stage 2 Part IV, global stage 3)',
  'reference-library': 'the master reference library of controlled scenes (docs/REFERENCE_LIBRARY.md)',
  'storyboard-test': 'the storyboard-level dev test of a dressed generated character (internal Stage 2 Part IV, global stage 3)',
  'visual-benchmark': 'the character visual benchmark runner (internal Stage 2 Part III, global stage 3)',
  'visual-quality': 'the human visual-quality run (internal Stage 2 Part V, global stage 3)',
};

interface RoleTable {
  folders: Record<string, Role>;
  run: string[];
  command: Record<string, string>;
  harness: Record<string, string>;
}
const ROLES: RoleTable = { folders: FOLDER_ROLES, run: RUN, command: COMMAND, harness: HARNESS };

/** The role of a src/pipeline module, or undefined when nothing classifies it. */
function roleOf(file: string, t: RoleTable): Role | undefined {
  const rel = path.relative(N('src/pipeline'), file).split(path.sep);
  if (rel.length > 1) return t.folders[rel[0]];
  const name = path.basename(file, '.ts');
  return t.run.includes(name) ? 'run' : name in t.command ? 'command' : name in t.harness ? 'harness' : undefined;
}

/**
 * The modules of `files` that hold only types: the compiler emits no code for them (at most an empty `export {}`), so
 * a run reaches them through type-only imports and nothing loads them (transports/types.ts).
 */
function typeModules(files: Source[]): Set<string> {
  const out = new Set<string>();
  const emptyExport = (s: ts.Statement) => ts.isExportDeclaration(s) && !s.moduleSpecifier && !!s.exportClause && ts.isNamedExports(s.exportClause) && s.exportClause.elements.length === 0;
  for (const f of files) {
    const js = ts.transpileModule(f.text, { fileName: f.file, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true } }).outputText;
    if (ts.createSourceFile(f.file.replace(/\.ts$/, '.js'), js, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS).statements.every(emptyExport)) out.add(N(f.file));
  }
  return out;
}

/** Role violations of the src/pipeline modules of `graph`; `types` holds its modules of types (typeModules). */
function roleViolations(graph: Graph, entries: string[], t: RoleTable, types: ReadonlySet<string> = new Set(), exceptions = DYNAMIC_EXCEPTIONS): string[] {
  const out: string[] = [];
  const modules = Object.keys(graph)
    .filter((f) => f.startsWith(N('src/pipeline/')))
    .sort();
  const names = [...t.run, ...Object.keys(t.command), ...Object.keys(t.harness)];
  for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) out.push(`${n}: classified twice`);
  for (const n of names) if (!modules.includes(path.join(N('src/pipeline'), `${n}.ts`))) out.push(`${n}: classified, but src/pipeline/${n}.ts does not exist: remove it from the table`);
  for (const d of Object.keys(t.folders)) if (!modules.some((f) => f.startsWith(path.join(N('src/pipeline'), d) + path.sep))) out.push(`${d}/: a folder role without a module: remove it`);
  const loaded = closure(graph, entries, { followDynamic: true, skip: declaredDynamic(exceptions) });
  // a module that holds only types is part of the run's program although nothing loads it (transports/types.ts): a
  // module of types classified by its folder is looked up in the closure that follows type-only imports too. Every
  // other run module must be loaded: a type-only import is erased by the compiler and does not wire a module into a run.
  const program = closure(graph, entries, { followDynamic: true, skip: declaredDynamic(exceptions), followTypes: true });
  const byFolder = (f: string) => path.relative(N('src/pipeline'), f).split(path.sep).length > 1;
  for (const f of modules) {
    const role = roleOf(f, t);
    if (!role) out.push(`${f}: not classified: add it to RUN, COMMAND or HARNESS in tests/architecture-production.test.ts (a production loads a run module; a harness never)`);
    else if (role === 'harness' && loaded.files.has(f)) out.push(`${f} is a harness and a production loads it: ${chainTo(loaded, f)}`);
    else if (role === 'run' && !(byFolder(f) && types.has(f) ? program : loaded).files.has(f))
      out.push(
        program.files.has(f)
          ? `${f} is a run module and a production reaches it only through type-only imports, which load nothing (${chainTo(program, f)}): import it by value from the run, or ${byFolder(f) ? 'move it out of its role folder' : 'classify it as command or harness'}`
          : `${f} is a run module and no production reaches it: classify it as command or harness, or remove it`,
      );
  }
  return out;
}

/* --------------------------------------------------------------------------------------------------- 3. Python */

/** The argument texts of a call whose opening parenthesis is at `open` (top-level commas only). */
function callArgs(code: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[') {
      if (depth++ > 0) cur += c;
    } else if (c === ')' || c === ']') {
      if (--depth === 0) {
        args.push(cur.trim());
        return args;
      }
      cur += c;
    } else if (c === ',' && depth === 1) {
      args.push(cur.trim());
      cur = '';
    } else if (c === "'" || c === '"') {
      const j = code.indexOf(c, i + 1);
      cur += code.slice(i, j + 1);
      i = j;
    } else cur += c;
  }
  throw new Error('unbalanced call');
}

/**
 * The value of a path expression of a Blender script: string literals, `__file__`, module-level names, `+` and the
 * os.path calls join, abspath, normpath, realpath and dirname. Paths are posix and absolute under `/`.
 */
function pathValue(expr: string, file: string, names: Map<string, string>, depth = 0): string {
  if (depth > 8) throw new Error(`too deep: ${expr}`);
  const e = expr.trim();
  const parts: string[] = [];
  let d = 0;
  let cur = '';
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === "'" || c === '"') {
      const j = e.indexOf(c, i + 1);
      cur += e.slice(i, j + 1);
      i = j;
    } else if (c === '(') (d++, (cur += c));
    else if (c === ')') (d--, (cur += c));
    else if (c === '+' && d === 0) (parts.push(cur), (cur = ''));
    else cur += c;
  }
  parts.push(cur);
  if (parts.length > 1) return parts.map((p) => pathValue(p, file, names, depth + 1)).join('');
  const lit = /^(['"])(.*)\1$/.exec(e);
  if (lit) return lit[2];
  if (e === '__file__') return '/' + file.split(path.sep).join('/');
  if (/^\w+$/.test(e)) {
    const v = names.get(e);
    if (v === undefined) throw new Error(`unknown name ${e}`);
    return pathValue(v, file, names, depth + 1);
  }
  const call = /^os\.path\.(join|abspath|normpath|realpath|dirname)\s*\(/.exec(e);
  if (call && e.endsWith(')')) {
    const args = callArgs(e, call[0].length - 1).map((a) => pathValue(a, file, names, depth + 1));
    if (call[1] === 'join') return path.posix.join(...args);
    if (call[1] === 'dirname') return path.posix.dirname(args[0]);
    return path.posix.normalize(args[0]);
  }
  throw new Error(`cannot evaluate ${e}`);
}

export interface PyEdge {
  /** `<folder> → <folder>` */
  edge: string;
  /** modules imported across it ('' for a sys.path entry alone) */
  module: string;
  at: string;
}

const engineDir = (folder: string) => folder.split('/').slice(0, 3).join('/');

/**
 * Edges between Python folders of different engines: a sys.path entry that names another engine's folder, and an import
 * of a module that only another engine's folder holds (modules resolve by name: the folder of the importing file first).
 */
export function pythonEdges(files: Source[]): { edges: PyEdge[]; problems: string[] } {
  const posix = (f: string) => f.split(path.sep).join('/');
  const where = new Map<string, string[]>();
  for (const f of files) {
    const mod = path.posix.basename(posix(f.file), '.py');
    where.set(mod, [...(where.get(mod) ?? []), path.posix.dirname(posix(f.file))]);
  }
  const edges: PyEdge[] = [];
  const problems: string[] = [];
  for (const [mod, dirs] of where) if (dirs.length > 1) problems.push(`two Python modules named ${mod} (${dirs.join(', ')}): an import of it depends on sys.path order; rename one`);
  for (const f of files) {
    const file = posix(f.file);
    const dir = path.posix.dirname(file);
    const code = pythonCode(f.text);
    const lines = code.split('\n');
    const names = new Map<string, string>();
    for (const ln of lines) {
      const m = /^([A-Za-z_]\w*)\s*=\s*(.+?)\s*$/.exec(ln);
      if (m && !names.has(m[1])) names.set(m[1], m[2]);
    }
    const cross = (to: string, module: string, line: number) => {
      if (to !== dir && engineDir(to) !== engineDir(dir)) edges.push({ edge: `${dir} → ${to}`, module, at: `${file}:${line}` });
    };
    lines.forEach((ln, i) => {
      const imported: string[] = [];
      const imp = /^\s*import\s+(.+)$/.exec(ln);
      if (imp) for (const part of imp[1].split(',')) imported.push(part.trim().split(/\s+/)[0].split('.')[0]);
      const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(ln);
      if (from) imported.push(from[1].split('.')[0]);
      for (const m of ln.matchAll(/importlib\.import_module\(\s*['"]([\w.]+)['"]/g)) imported.push(m[1].split('.')[0]);
      for (const mod of imported) {
        const dirs = where.get(mod);
        if (!dirs || dirs.includes(dir)) continue;
        cross(dirs[0], mod, i + 1);
      }
      for (const m of ln.matchAll(/sys\.path\.(insert|append)\s*\(/g)) {
        try {
          const args = callArgs(ln, m.index! + m[0].length - 1);
          const target = pathValue(m[1] === 'insert' ? args[1] : args[0], file, names);
          const rel = path.posix.relative('/', path.posix.normalize(target));
          if (rel.startsWith('src/engines/')) cross(rel, '', i + 1);
          else problems.push(`${file}:${i + 1}: sys.path entry ${rel} is outside src/engines`);
        } catch (err) {
          problems.push(`${file}:${i + 1}: cannot resolve the sys.path entry (${(err as Error).message}): build it from __file__ with os.path calls or a module-level name`);
        }
      }
    });
  }
  return { edges, problems };
}

/**
 * The declared Python edges between engine folders, each with every module it carries. A shared Python package for these
 * helpers is deferred (CROSS_STAGE_WEAKNESSES.md DF10: moving mh.py changes cyclesSourceHash and re-keys every Cycles
 * frame), so the edges are declared and tested here instead. The character → cycles edge runs against the TypeScript
 * dependency (cycles depends on character): a cycle across the two languages (W11).
 */
const PYTHON_EDGES: Record<string, { modules: string[]; why: string }> = {
  'src/engines/character/generation/blender → src/engines/cycles/blender': {
    modules: ['acting', 'grip', 'identity_asset', 'mh', 'pose'],
    why: 'the body generator and its tools build on the production builder: MakeHuman reading (mh.py), the P0 pose and identity measurement (identity_asset.py) and the acting and grip helpers for storyboard frames',
  },
  'src/engines/character-detail/blender → src/engines/character/generation/blender': {
    modules: ['vertex_labels'],
    why: 'head_export.py labels vertices with the generator’s own implementation (one dominant_labels for both engines)',
  },
  'src/engines/deformation/blender → src/engines/character/generation/blender': {
    modules: ['body_gen'],
    why: 'rig_tool.py exports and measures the generated body with the generator’s own C10 measurement',
  },
  'src/engines/deformation/blender → src/engines/cycles/blender': {
    modules: ['identity_asset'],
    why: 'rig_tool.py poses the body with the P0 helpers (on sys.path once body_gen is imported)',
  },
  'src/engines/physics/blender → src/engines/character/generation/blender': {
    modules: ['body_gen'],
    why: 'export_dressed.py exports the dressed generated body for the garment engine',
  },
  'src/engines/physics/blender → src/engines/cycles/blender': {
    modules: ['identity_asset'],
    why: 'export_dressed.py poses the body with the P0 helpers',
  },
};

/** Differences between found and declared edges, each with the place that makes it. */
function pythonViolations(found: PyEdge[], declared: Record<string, { modules: string[] }>): string[] {
  const out: string[] = [];
  const byEdge = new Map<string, PyEdge[]>();
  for (const e of found) byEdge.set(e.edge, [...(byEdge.get(e.edge) ?? []), e]);
  for (const [edge, es] of [...byEdge].sort()) {
    const mods = [...new Set(es.map((e) => e.module).filter(Boolean))].sort();
    const d = declared[edge];
    if (!d) {
      out.push(
        `undeclared Python edge ${edge} (${es.map((e) => `${e.at}${e.module ? ` ${e.module}` : ''}`).join(', ')}): declare it in PYTHON_EDGES with its modules and why, or remove the dependency`,
      );
      continue;
    }
    const extra = mods.filter((m) => !d.modules.includes(m));
    const gone = d.modules.filter((m) => !mods.includes(m));
    if (extra.length)
      out.push(
        `${edge} carries undeclared modules ${extra.join(', ')} (${es
          .filter((e) => extra.includes(e.module))
          .map((e) => e.at)
          .join(', ')})`,
      );
    if (gone.length) out.push(`${edge} no longer carries ${gone.join(', ')}: remove them from PYTHON_EDGES`);
  }
  for (const edge of Object.keys(declared)) if (!byEdge.has(edge)) out.push(`${edge} is declared but no Python file makes it: remove it from PYTHON_EDGES`);
  return out;
}

/* ------------------------------------------------------------------------------------------------------- tests */

/* -------------------------------------------------------------------------------------------------- 4. content keys */

/** The modules whose recorded keys (or their one definition) are in a lenient encoding (ADR-049, "Which encoding a new key uses"). */
const RECORDED_KEYS = [
  'src/core/generation/artifact.ts',
  'src/core/look/index.ts',
  'src/engines/character/look-approval.ts',
  'src/engines/character/production-contract.ts',
  'src/engines/character/system/appearance.ts',
  'src/engines/character/system/asset-registry.ts',
  'src/engines/character/system/fingerprint.ts',
  'src/engines/character/system/grasp.ts',
  'src/engines/character/system/variants.ts',
  'src/engines/render/host/render-shot.ts',
  'src/engines/render/profiles.ts',
  'src/pipeline/cache.ts',
  'src/pipeline/production.ts',
  'src/pipeline/reference-library.ts',
  'src/pipeline/render-backends/threejs.ts',
];

/** Modules outside `recorded` that call a lenient encoding (hashJson, hash16, hashOf of 'sorted' or 'stable'), and rows that no longer hold. */
function lenientKeyViolations(files: Source[], recorded: readonly string[]): string[] {
  const calls = (text: string) => /^(?!\s*(?:\/?\*|\/\/)).*(?:\b(?:hashJson|hash16)\(|\bhashOf\(\s*'(?:sorted|stable)')/m.test(text);
  const lenient = files.filter((f) => calls(f.text)).map((f) => f.file);
  return [
    ...lenient.filter((f) => !recorded.includes(f)).map((f) => `${f} makes a key in a lenient encoding: use hashOf('stable-strict', …) (ADR-049)`),
    ...recorded.filter((f) => !lenient.includes(f)).map((f) => `${f} makes no key in a lenient encoding any more: remove it from RECORDED_KEYS`),
  ];
}

describe('architecture: what a production reaches', () => {
  const g = sourceGraph();
  const entries = productionEntries();

  it('the production entries are fae and the command modules it discovers', () => {
    expect(entries[0]).toBe(N('src/cli/main.ts'));
    expect(entries).toContain(N('src/cli/commands/produce.ts'));
    expect(entries.some((f) => path.basename(f).startsWith('_'))).toBe(false);
    for (const f of entries) expect(f in g, f).toBe(true);
  });

  it('of an engine no production consumes, a production loads only its manifest', () => {
    const engines = notConsumed(ENGINES);
    // read from the manifests: today the four validation-only engines (ADR-048)
    expect(engines.map((e) => e.id).sort()).toEqual(['character-detail', 'deformation', 'motion', 'physics']);
    expect(closureViolations(g, entries, ENGINES)).toEqual([]);
    const c = closure(g, entries, { followDynamic: true, skip: declaredDynamic(DYNAMIC_EXCEPTIONS) });
    for (const e of engines) expect(c.files.has(e.manifest), e.manifest).toBe(true);
  });

  it('every declared dynamic exception is an import() the source still makes', () => {
    for (const x of DYNAMIC_EXCEPTIONS) expect(g[x.from]?.some((e) => e.to === x.to && e.dynamic) ?? false, `${x.from} → ${x.to}: remove the exception`).toBe(true);
  });

  it('a module a production may load reads no test fixture but the declared ones', () => {
    const loaded = closure(g, entries, { followDynamic: true, skip: declaredDynamic(DYNAMIC_EXCEPTIONS) });
    // the closure, and the command modules a run may load once it is wired to them
    const scope = new Set([...loaded.files, ...Object.keys(COMMAND).map((n) => path.join(N('src/pipeline'), `${n}.ts`))]);
    // the declared readers are read wherever they are, so that a stale row says which fact changed
    const files = [...new Set([...scope, ...TEST_DATA_READS.map((d) => d.file).filter((f) => fs.existsSync(f))])].sort();
    expect(testDataViolations(testDataReads(files.map((f) => ({ file: f.split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))), TEST_DATA_READS, scope)).toEqual([]);
  });

  it('the preflight boundary repair holds: the appearance runner is not loaded by a production (W3)', () => {
    const c = closure(g, entries, { followDynamic: true, skip: declaredDynamic(DYNAMIC_EXCEPTIONS) });
    expect(c.files.has(N('src/pipeline/preflight.ts'))).toBe(true);
    expect(c.files.has(N('src/pipeline/makehuman.ts'))).toBe(true);
    expect(c.files.has(N('src/pipeline/appearance.ts'))).toBe(false);
  });

  it('every module of src/pipeline has a role; no harness is loaded by a production and every run module is reached', () => {
    expect(roleViolations(g, entries, ROLES, typeModules(sourceFiles('src/pipeline', ['.ts'])))).toEqual([]);
  });

  it('Python edges between engine folders equal the declared table', () => {
    const { edges, problems } = pythonEdges(sourceFiles('src/engines', ['.py']));
    expect(problems).toEqual([]);
    expect(edges.length).toBeGreaterThan(0);
    expect(pythonViolations(edges, PYTHON_EDGES)).toEqual([]);
  });

  it('a content key made since ADR-049 is in the strict canonical encoding (W19)', () => {
    expect(lenientKeyViolations(sourceFiles('src', ['.ts']), RECORDED_KEYS)).toEqual([]);
  });
});

describe('architecture guards: negative controls (synthetic trees)', () => {
  const engine = (id: string, production: boolean): Pick<EngineManifest, 'id' | 'entry' | 'activation'> => ({
    id,
    entry: `src/engines/${id}/index.ts`,
    activation: { switch: 'run-mode', env: 'FAE_X', production, opensWith: 'x.md' },
  });
  const edge = (to: string, o: Partial<Edge> = {}): Edge => ({ to: N(to), typeOnly: false, dynamic: false, ...o });
  const tree = (g: Record<string, Edge[]>): Graph => {
    const out: Graph = {};
    for (const [f, es] of Object.entries(g)) out[N(f)] = es;
    for (const es of Object.values(g)) for (const e of es) out[e.to] ??= [];
    return out;
  };
  const ENTRY = 'src/cli/main.ts';
  const ENGINES_X = [engine('alpha', false), engine('beta', true)];

  it('a run module that imports an inner file of an engine no production consumes fails, naming the chain', () => {
    const g = tree({
      [ENTRY]: [edge('src/pipeline/runner.ts')],
      'src/pipeline/runner.ts': [edge('src/engines/alpha/manifest.ts'), edge('src/engines/alpha/solver.ts')],
    });
    expect(closureViolations(g, [N(ENTRY)], ENGINES_X, [])).toEqual([
      `${N('src/engines/alpha/solver.ts')} (engine "alpha", which no production consumes) is loaded: ${[ENTRY, 'src/pipeline/runner.ts', 'src/engines/alpha/solver.ts'].map(N).join(' → ')}`,
    ]);
  });

  it('only the manifest, a consumed engine, a type-only import and a declared import() pass', () => {
    const g = tree({
      [ENTRY]: [edge('src/pipeline/runner.ts'), edge('src/pipeline/plan.ts')],
      'src/pipeline/runner.ts': [edge('src/engines/alpha/manifest.ts'), edge('src/engines/beta/inner.ts'), edge('src/engines/alpha/types.ts', { typeOnly: true })],
      'src/pipeline/plan.ts': [edge('src/engines/alpha/index.ts', { dynamic: true })],
    });
    const declared = [{ from: N('src/pipeline/plan.ts'), to: N('src/engines/alpha/index.ts'), why: 'test' }];
    expect(closureViolations(g, [N(ENTRY)], ENGINES_X, declared)).toEqual([]);
    // without the declaration the import() is followed and fails
    expect(closureViolations(g, [N(ENTRY)], ENGINES_X, [])).toHaveLength(1);
  });

  it('the declared import() does not cover a static import of the same engine, nor an import() of another file', () => {
    const declared = [{ from: N('src/pipeline/plan.ts'), to: N('src/engines/alpha/index.ts'), why: 'test' }];
    const staticImport = tree({ [ENTRY]: [edge('src/pipeline/plan.ts')], 'src/pipeline/plan.ts': [edge('src/engines/alpha/index.ts')] });
    expect(closureViolations(staticImport, [N(ENTRY)], ENGINES_X, declared)).toHaveLength(1);
    const otherTarget = tree({ [ENTRY]: [edge('src/pipeline/plan.ts')], 'src/pipeline/plan.ts': [edge('src/engines/alpha/inner.ts', { dynamic: true })] });
    expect(closureViolations(otherTarget, [N(ENTRY)], ENGINES_X, declared)).toHaveLength(1);
    const otherFile = tree({ [ENTRY]: [edge('src/pipeline/other.ts')], 'src/pipeline/other.ts': [edge('src/engines/alpha/index.ts', { dynamic: true })] });
    expect(closureViolations(otherFile, [N(ENTRY)], ENGINES_X, declared)).toHaveLength(1);
  });

  it('a new key in a lenient encoding fails, a comment about one does not, and a stale row fails (W19)', () => {
    const src = (name: string, text: string): Source => ({ file: `src/${name}.ts`, text });
    const files = [
      src('recorded', "export const k = (v: unknown) => hashOf('sorted', v, 16);"),
      src('strict', "/** not `hash16(v)` */\nexport const k = hashOf('stable-strict', v, 16);\n// hashJson(v)"),
      src('a', 'const k = {\n  key: hashJson(body),\n};'),
      src('b', "const k = hashOf(\n  'stable',\n  v);"),
    ];
    expect(lenientKeyViolations(files, ['src/recorded.ts', 'src/strict.ts'])).toEqual([
      "src/a.ts makes a key in a lenient encoding: use hashOf('stable-strict', …) (ADR-049)",
      "src/b.ts makes a key in a lenient encoding: use hashOf('stable-strict', …) (ADR-049)",
      'src/strict.ts makes no key in a lenient encoding any more: remove it from RECORDED_KEYS',
    ]);
  });

  it('the old preflight import (preflight → appearance) fails the harness rule (the W3 repair)', () => {
    const g = tree({
      [ENTRY]: [edge('src/pipeline/preflight.ts')],
      'src/pipeline/preflight.ts': [edge('src/pipeline/appearance.ts')],
    });
    const t: RoleTable = { folders: {}, run: ['preflight'], command: {}, harness: { appearance: 'test' } };
    expect(roleViolations(g, [N(ENTRY)], t)).toEqual([
      `${N('src/pipeline/appearance.ts')} is a harness and a production loads it: ${[ENTRY, 'src/pipeline/preflight.ts', 'src/pipeline/appearance.ts'].map(N).join(' → ')}`,
    ]);
  });

  it('a harness reached from a command fails; an unclassified module, an unreached run module and stale rows fail', () => {
    const g = tree({
      [ENTRY]: [edge('src/pipeline/runner.ts')],
      'src/cli/commands/bench.ts': [edge('src/pipeline/bench-meta.ts')],
      'src/pipeline/runner.ts': [edge('src/pipeline/transports/types.ts', { typeOnly: true })],
      'src/pipeline/orphan.ts': [],
      'src/pipeline/new.ts': [],
    });
    const t: RoleTable = { folders: { gone: 'run', transports: 'run' }, run: ['runner', 'orphan', 'removed'], command: {}, harness: { 'bench-meta': 'test' } };
    expect(roleViolations(g, [N(ENTRY), N('src/cli/commands/bench.ts')], t, new Set([N('src/pipeline/transports/types.ts')]))).toEqual([
      'removed: classified, but src/pipeline/removed.ts does not exist: remove it from the table',
      'gone/: a folder role without a module: remove it',
      `${N('src/pipeline/bench-meta.ts')} is a harness and a production loads it: ${N('src/cli/commands/bench.ts')} → ${N('src/pipeline/bench-meta.ts')}`,
      `${N('src/pipeline/new.ts')}: not classified: add it to RUN, COMMAND or HARNESS in tests/architecture-production.test.ts (a production loads a run module; a harness never)`,
      `${N('src/pipeline/orphan.ts')} is a run module and no production reaches it: classify it as command or harness, or remove it`,
    ]);
    // a module classified twice
    expect(roleViolations(g, [N(ENTRY)], { folders: {}, run: ['runner'], command: { runner: 'x' }, harness: {} })[0]).toBe('runner: classified twice');
  });

  it('a top-level run module reached only through a type-only import fails; a type module of a role folder passes', () => {
    // the shape of the unwired QC stage: stages/qc.ts no longer imports character-qc by value, while run-context.ts
    // still imports a type from it (the compiler erases that import, so no run loads character-qc)
    const g = tree({
      [ENTRY]: [edge('src/pipeline/runner.ts')],
      'src/pipeline/runner.ts': [edge('src/pipeline/stages/qc.ts'), edge('src/pipeline/run-context.ts'), edge('src/pipeline/transports/types.ts', { typeOnly: true })],
      'src/pipeline/run-context.ts': [edge('src/pipeline/character-qc.ts', { typeOnly: true })],
      'src/pipeline/stages/qc.ts': [],
    });
    const t: RoleTable = { folders: { stages: 'run', transports: 'run' }, run: ['runner', 'run-context', 'character-qc'], command: {}, harness: {} };
    const types = new Set([N('src/pipeline/transports/types.ts')]);
    expect(roleViolations(g, [N(ENTRY)], t, types)).toEqual([
      `${N('src/pipeline/character-qc.ts')} is a run module and a production reaches it only through type-only imports, which load nothing (${[ENTRY, 'src/pipeline/runner.ts', 'src/pipeline/run-context.ts', 'src/pipeline/character-qc.ts'].map(N).join(' → ')}): import it by value from the run, or classify it as command or harness`,
    ]);
    // wired again by a value import: no violation
    g[N('src/pipeline/stages/qc.ts')] = [edge('src/pipeline/character-qc.ts')];
    expect(roleViolations(g, [N(ENTRY)], t, types)).toEqual([]);
    // a top-level module of types in RUN is not exempt: it is held to the value closure too
    g[N('src/pipeline/runner.ts')].push(edge('src/pipeline/run-types.ts', { typeOnly: true }));
    g[N('src/pipeline/run-types.ts')] = [];
    expect(roleViolations(g, [N(ENTRY)], { ...t, run: [...t.run, 'run-types'] }, new Set([...types, N('src/pipeline/run-types.ts')]))).toHaveLength(1);
  });

  it('a module of a role folder that holds code and is reached only through a type-only import fails; a module of types there passes', () => {
    // the shape of an unwired backend: render-backends/index.ts no longer imports cycles.ts and backends.ts no longer
    // re-exports from it, while backends.ts still imports the type CyclesShotPlan from it
    const g = tree({
      [ENTRY]: [edge('src/pipeline/backends.ts')],
      'src/pipeline/backends.ts': [
        edge('src/pipeline/render-backends/index.ts'),
        edge('src/pipeline/render-backends/cycles.ts', { typeOnly: true }),
        edge('src/pipeline/render-backends/types.ts', { typeOnly: true }),
      ],
    });
    const t: RoleTable = { folders: { 'render-backends': 'run' }, run: ['backends'], command: {}, harness: {} };
    const types = new Set([N('src/pipeline/render-backends/types.ts')]);
    expect(roleViolations(g, [N(ENTRY)], t, types)).toEqual([
      `${N('src/pipeline/render-backends/cycles.ts')} is a run module and a production reaches it only through type-only imports, which load nothing (${[ENTRY, 'src/pipeline/backends.ts', 'src/pipeline/render-backends/cycles.ts'].map(N).join(' → ')}): import it by value from the run, or move it out of its role folder`,
    ]);
    // the module of types fails too when it is not one
    expect(roleViolations(g, [N(ENTRY)], t)).toHaveLength(2);
    // wired again by a value import: no violation
    g[N('src/pipeline/render-backends/index.ts')] = [edge('src/pipeline/render-backends/cycles.ts')];
    expect(roleViolations(g, [N(ENTRY)], t, types)).toEqual([]);
  });

  it('a module of types is one the compiler emits no code for', () => {
    const files: Source[] = [
      {
        file: 'src/pipeline/transports/types.ts',
        text: "import type { A } from '../a.js';\nimport { B } from '../b.js';\nexport interface T { a: A; b: B }\nexport type U = 'x' | 'y';\nexport type { V } from '../v.js';\nexport type * from '../w.js';",
      },
      { file: 'src/pipeline/render-backends/types.ts', text: "export interface T { a: number }\nexport const FEATURES = ['blur'] as const;" },
      { file: 'src/pipeline/render-backends/index.ts', text: "export * from './types.js';" },
      { file: 'src/pipeline/side.ts', text: "import './effect.js';\nexport type X = 1;" },
    ];
    expect([...typeModules(files)]).toEqual([N('src/pipeline/transports/types.ts')]);
  });

  it('a module in a role folder is classified by the folder', () => {
    const t: RoleTable = { folders: { stages: 'run' }, run: [], command: {}, harness: {} };
    expect(roleOf(N('src/pipeline/stages/new-stage.ts'), t)).toBe('run');
    expect(roleOf(N('src/pipeline/other/x.ts'), t)).toBeUndefined();
  });

  it('a read of a test fixture fails unless declared; a comment, a longer string or a test file named as evidence does not count; stale rows fail', () => {
    const files: Source[] = [
      { file: 'src/pipeline/run.ts', text: "// tests/fixtures/a.json\nconst A = 'tests/fixtures/a.json';\nconst m = 'see tests/fixtures/x';\nconst e = 'tests/look.test.ts';" },
      { file: 'src/pipeline/ok.ts', text: "const B = { file: 'tests/fixtures/b.json' };" },
    ];
    const declared = [
      { file: N('src/pipeline/ok.ts'), path: 'tests/fixtures/b.json', why: 'test' },
      { file: N('src/pipeline/gone.ts'), path: 'tests/fixtures/c.json', why: 'test' },
    ];
    expect(testDataViolations(testDataReads(files), declared)).toEqual([
      `src/pipeline/run.ts:2 reads tests/fixtures/a.json, and a production may load ${N('src/pipeline/run.ts')}: move the data out of tests/fixtures/ (config/ or assets/ with its licence) or declare it in TEST_DATA_READS with why`,
      `${N('src/pipeline/gone.ts')} no longer reads tests/fixtures/c.json: remove it from TEST_DATA_READS`,
    ]);
  });

  it('a declared reader that left the production scope but still reads its fixture is told so; its other reads are not checked', () => {
    // the shape of the unwired QC stage: character-plan.ts still reads the rig fixture, but no production loads it
    const files: Source[] = [
      { file: 'src/pipeline/run.ts', text: "const A = 'tests/fixtures/a.json';" },
      { file: 'src/pipeline/left.ts', text: "const B = 'tests/fixtures/b.json';\nconst O = 'tests/fixtures/other.json';" },
    ];
    const declared = [
      { file: N('src/pipeline/run.ts'), path: 'tests/fixtures/a.json', why: 'test' },
      { file: N('src/pipeline/left.ts'), path: 'tests/fixtures/b.json', why: 'test' },
    ];
    const scope = new Set([N('src/pipeline/run.ts')]);
    expect(testDataViolations(testDataReads(files), declared, scope)).toEqual([
      `${N('src/pipeline/left.ts')} still reads tests/fixtures/b.json, but no production loads it any more: wire it back into the run, or remove it from TEST_DATA_READS`,
    ]);
  });

  it('a declared reader that no longer reads its fixture is told so, in the production scope and out of it', () => {
    const files: Source[] = [
      { file: 'src/pipeline/stopped.ts', text: 'const A = 1;' },
      { file: 'src/pipeline/gone.ts', text: 'const B = 2;' },
    ];
    const declared = [
      { file: N('src/pipeline/stopped.ts'), path: 'tests/fixtures/a.json', why: 'test' },
      { file: N('src/pipeline/gone.ts'), path: 'tests/fixtures/b.json', why: 'test' },
    ];
    const scope = new Set([N('src/pipeline/stopped.ts')]);
    expect(testDataViolations(testDataReads(files), declared, scope)).toEqual([
      `${N('src/pipeline/stopped.ts')} no longer reads tests/fixtures/a.json: remove it from TEST_DATA_READS`,
      `${N('src/pipeline/gone.ts')} no longer reads tests/fixtures/b.json, and no production loads it: remove it from TEST_DATA_READS`,
    ]);
  });

  it('a read of a test fixture built from path segments fails too (the spelling src/cli/motion.ts and detail-bench.ts use)', () => {
    const files: Source[] = [
      {
        file: 'src/pipeline/run.ts',
        text: [
          "const rig = fs.readFileSync(path.join(paths.root, 'tests', 'fixtures', 'motion', file), 'utf8');",
          "const all = path.join(paths.root, 'tests/fixtures', 'motion/makehuman-rig.json');",
          "const one = path.join(paths.root, 'tests/fixtures/b.json', 'x');",
          "const other = path.join(paths.root, 'tests', 'blender', 'probe.py');",
          "const words = log('tests', 'fixtures are fine');",
        ].join('\n'),
      },
    ];
    expect(testDataReads(files).map((r) => `${r.at} ${r.path}`)).toEqual([
      'src/pipeline/run.ts:1 tests/fixtures/motion',
      'src/pipeline/run.ts:2 tests/fixtures/motion/makehuman-rig.json',
      'src/pipeline/run.ts:3 tests/fixtures/b.json',
    ]);
    expect(testDataViolations(testDataReads(files), [])[0]).toBe(
      `src/pipeline/run.ts:1 reads tests/fixtures/motion, and a production may load ${N('src/pipeline/run.ts')}: move the data out of tests/fixtures/ (config/ or assets/ with its licence) or declare it in TEST_DATA_READS with why`,
    );
  });

  it('Python: an undeclared edge fails by sys.path and by import; comments, docstrings and local modules do not count', () => {
    const files: Source[] = [
      { file: N('src/engines/cycles/blender/mh.py'), text: 'import os\n' },
      { file: N('src/engines/cycles/blender/pose.py'), text: '' },
      { file: N('src/engines/motion/blender/helper.py'), text: '' },
      {
        file: N('src/engines/motion/blender/track.py'),
        text: [
          '"""',
          'import mh  (a docstring, not an import)',
          '"""',
          'import os, sys',
          'HERE = os.path.dirname(os.path.abspath(__file__))',
          "CYC = os.path.abspath(os.path.join(HERE, '..', '..', 'cycles', 'blender'))",
          'sys.path.insert(0, CYC)',
          'import mh  # noqa: E402',
          'import helper',
          '# import pose',
          'def f():',
          "    pose = importlib.import_module('pose')",
        ].join('\n'),
      },
    ];
    const { edges, problems } = pythonEdges(files);
    expect(problems).toEqual([]);
    expect(edges).toEqual([
      { edge: 'src/engines/motion/blender → src/engines/cycles/blender', module: '', at: 'src/engines/motion/blender/track.py:7' },
      { edge: 'src/engines/motion/blender → src/engines/cycles/blender', module: 'mh', at: 'src/engines/motion/blender/track.py:8' },
      { edge: 'src/engines/motion/blender → src/engines/cycles/blender', module: 'pose', at: 'src/engines/motion/blender/track.py:12' },
    ]);
    expect(pythonViolations(edges, {})).toEqual([
      'undeclared Python edge src/engines/motion/blender → src/engines/cycles/blender (src/engines/motion/blender/track.py:7, src/engines/motion/blender/track.py:8 mh, src/engines/motion/blender/track.py:12 pose): declare it in PYTHON_EDGES with its modules and why, or remove the dependency',
    ]);
    expect(pythonViolations(edges, { 'src/engines/motion/blender → src/engines/cycles/blender': { modules: ['mh'] } })).toEqual([
      'src/engines/motion/blender → src/engines/cycles/blender carries undeclared modules pose (src/engines/motion/blender/track.py:12)',
    ]);
    expect(pythonViolations(edges, { 'src/engines/motion/blender → src/engines/cycles/blender': { modules: ['mh', 'pose', 'grip'] }, 'a → b': { modules: [] } })).toEqual([
      'src/engines/motion/blender → src/engines/cycles/blender no longer carries grip: remove them from PYTHON_EDGES',
      'a → b is declared but no Python file makes it: remove it from PYTHON_EDGES',
    ]);
  });

  it('Python: a sys.path entry it cannot resolve, and two modules with one name, are problems', () => {
    const { problems } = pythonEdges([
      { file: N('src/engines/a/blender/x.py'), text: 'sys.path.insert(0, some_function())\n' },
      { file: N('src/engines/a/blender/dup.py'), text: '' },
      { file: N('src/engines/b/blender/dup.py'), text: '' },
    ]);
    expect(problems).toEqual([
      'two Python modules named dup (src/engines/a/blender, src/engines/b/blender): an import of it depends on sys.path order; rename one',
      'src/engines/a/blender/x.py:1: cannot resolve the sys.path entry (cannot evaluate some_function()): build it from __file__ with os.path calls or a module-level name',
    ]);
  });

  it('Python path values: the forms the Blender scripts use', () => {
    const names = new Map([
      ['HERE', 'os.path.dirname(os.path.abspath(__file__))'],
      ['ENGINES', "os.path.abspath(os.path.join(HERE, '..', '..'))"],
      ['REPO', "os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..'))"],
    ]);
    const f = N('src/engines/physics/blender/export_dressed.py');
    expect(pathValue("ENGINES + '/cycles/blender'", f, names)).toBe('/src/engines/cycles/blender');
    expect(pathValue("os.path.join(REPO, 'src/engines/character/generation/blender')", f, names)).toBe('/src/engines/character/generation/blender');
    expect(pathValue('HERE', f, names)).toBe('/src/engines/physics/blender');
  });
});
